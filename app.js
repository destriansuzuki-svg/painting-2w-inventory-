function inventoryApp() {
  return {
    config: window.APP_CONFIG || {},
    activeTab: 'dashboard',
    tabs: [
      { id: 'dashboard', label: 'Dashboard' },
      { id: 'mrp', label: 'Kalkulator MRP' },
      { id: 'trx', label: 'Transaksi IN / OUT' },
      { id: 'batches', label: 'Batch & 1 Lot Lock' },
      { id: 'alerts', label: 'Alert Queue' }
    ],
    loading: false,
    authError: '',
    toast: { type: 'success', message: '' },
    loginForm: { username: '', password: '' },
    session: { token: '', user: null, expiresAt: 0 },
    data: { summary: [], batches: [], racks: [], alerts: [], materials: [], formulas: [], mrpPlans: [] },
    mrpForm: { formula_id: '', target_unit: 350, tgl_produksi: new Date().toISOString().slice(0, 10) },
    mrpResult: null,
    trxInForm: { material_id: '', no_lot_pabrik: '', rak_id: '', qty_kaleng: 1, qty_liter: 4, tgl_expired: '' },
    trxOutForm: { batch_id: '', qty_liter: 1, referensi_plan_id: '', override_fefo_reason: '' },
    lockForm: { lot_key: '', qc_ref_no: '' },
    rackChart: null,
    scannerActive: false,
    qrScanner: null,

    init() {
      const raw = sessionStorage.getItem('p2w_session');
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (parsed.expiresAt > Date.now() && parsed.user && parsed.token) {
          this.session = parsed;
          this.refreshAll();
        } else {
          this.logout();
        }
      } catch (_) {
        this.logout();
      }
    },

    notify(message, type = 'success') {
      this.toast = { message, type };
    },

    switchTab(tab) {
      this.activeTab = tab;
      if (tab === 'dashboard') {
        this.$nextTick(() => this.renderRackChart());
      }
    },

    canQuarantine() {
      const role = String((this.session.user && this.session.user.Role) || '').toUpperCase();
      return ['ADMIN_EHS', 'PIC_EHS', 'QC', 'EHS', 'ADMIN'].includes(role);
    },

    async apiGet(params) {
      const qs = new URLSearchParams(params).toString();
      const res = await fetch(`${this.config.API_URL}?${qs}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || 'Request GET gagal');
      return json;
    },

    async apiPost(payload, includeAuth = true) {
      const body = Object.assign({}, payload);
      if (includeAuth) {
        if (!this.session.token) {
          this.logout();
          throw new Error('Sesi login tidak ditemukan. Silakan login kembali.');
        }
        body.token = this.session.token;
        body.user_pic = this.session.user ? this.session.user.Username : '';
      }

      const res = await fetch(this.config.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body)
      });
      const json = await res.json();
      if (!json.ok) {
        if (/sesi login|token|unauthorized/i.test(json.error || '')) this.logout();
        throw new Error(json.error || 'Request POST gagal');
      }
      return json;
    },

    async login() {
      this.authError = '';
      this.loading = true;
      try {
        const res = await this.apiPost({
          action: 'login',
          username: this.loginForm.username.trim(),
          password: this.loginForm.password
        }, false);

        const { token, expiresAt, user } = res.data;
        this.session = { token, expiresAt, user };
        sessionStorage.setItem('p2w_session', JSON.stringify(this.session));
        this.loginForm.password = '';
        await this.refreshAll();
      } catch (e) {
        this.authError = e.message;
      } finally {
        this.loading = false;
      }
    },

    logout() {
      if (this.qrScanner && this.scannerActive) {
        this.qrScanner.stop().catch(() => {});
        this.scannerActive = false;
      }
      this.session = { token: '', user: null, expiresAt: 0 };
      sessionStorage.removeItem('p2w_session');
    },

    async refreshAll() {
      this.loading = true;
      try {
        const res = await this.apiGet({ action: 'dashboard' });
        this.applyDashboardData(res);
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.loading = false;
      }
    },

    applyDashboardData(res) {
      this.data = {
        summary: res.summary || [],
        batches: res.batches || [],
        racks: res.racks || [],
        alerts: res.alerts || [],
        materials: res.materials || [],
        formulas: res.formulas || [],
        mrpPlans: res.mrpPlans || []
      };
      if (!this.mrpForm.formula_id && this.data.formulas.length) {
        this.mrpForm.formula_id = this.data.formulas[0].Formula_ID;
      }
      this.$nextTick(() => this.renderRackChart());
    },

    renderRackChart() {
      const ctx = document.getElementById('rackChart');
      if (!ctx || !window.Chart) return;
      if (this.rackChart) this.rackChart.destroy();
      this.rackChart = new Chart(ctx, {
        type: 'bar',
        data: {
          labels: this.data.racks.map(r => r.Rak_ID),
          datasets: [{
            label: 'Okupansi (%)',
            data: this.data.racks.map(r => Number(r.Okupansi_Pct || 0)),
            backgroundColor: this.data.racks.map(r => Number(r.Okupansi_Pct || 0) >= Number(r.Lock_Pct || 90) ? '#dc2626' : '#0284c7')
          }]
        },
        options: { scales: { y: { beginAtZero: true, max: 110 } } }
      });
    },

    async calcMrp() {
      try {
        const res = await this.apiGet({
          action: 'calc_mrp',
          formula_id: this.mrpForm.formula_id,
          target_unit: this.mrpForm.target_unit
        });
        this.mrpResult = res.data;
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async saveMrp() {
      try {
        const res = await this.apiPost(Object.assign({ action: 'save_mrp' }, this.mrpForm));
        this.mrpResult = res.data;
        this.notify(`Plan ${res.data.Plan_ID} tersimpan.`);
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async submitTrxIn() {
      try {
        const res = await this.apiPost(Object.assign({ action: 'trx_in' }, this.trxInForm));
        this.notify(`Transaksi IN sukses (${res.data.trxId}) • Batch ${res.data.batchId}`);
        await this.refreshAll();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async submitTrxOut() {
      try {
        const res = await this.apiPost(Object.assign({ action: 'trx_out' }, this.trxOutForm));
        this.notify(`Transaksi OUT sukses (${res.data.trxId}) • Sisa ${res.data.sisaBaru} L`);
        this.trxOutForm.override_fefo_reason = '';
        await this.refreshAll();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async quarantineLot(lock) {
      if (!this.canQuarantine()) {
        this.notify('Akses ditolak: hanya role EHS/QC yang boleh mengunci/membuka lot.', 'error');
        return;
      }
      try {
        const res = await this.apiPost({
          action: 'quarantine_lot',
          lot_key: this.lockForm.lot_key,
          qc_ref_no: this.lockForm.qc_ref_no,
          lock
        });
        this.notify(`Lot ${res.data.lotKey} diupdate (${res.data.affected} batch terdampak).`);
        await this.refreshAll();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async ackAlert(alertId) {
      try {
        await this.apiPost({ action: 'ack_alert', alert_id: alertId });
        this.notify(`Alert ${alertId} di-ACK.`);
        await this.refreshAll();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async runAlertEngine(forceEmailTest) {
      try {
        const res = await this.apiPost({ action: 'run_alerts', force_email_test: forceEmailTest });
        this.notify(`Evaluasi selesai: ${res.data.insertedAlerts} alert baru, emailSent=${res.data.emailSent}`);
        await this.refreshAll();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    toggleScanner() {
      if (this.scannerActive) {
        if (this.qrScanner) this.qrScanner.stop().catch(() => {});
        this.scannerActive = false;
        return;
      }
      this.scannerActive = true;
      this.$nextTick(() => {
        this.qrScanner = new Html5Qrcode('qr-reader');
        this.qrScanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: 220 },
          (decoded) => {
            this.trxOutForm.batch_id = decoded.trim();
            this.toggleScanner();
            this.notify(`QR Batch terbaca: ${this.trxOutForm.batch_id}`);
          },
          () => {}
        ).catch(() => this.notify('Kamera tidak tersedia/diizinkan.', 'error'));
      });
    },

    totalValidLiter() {
      return this.data.summary.reduce((a, b) => a + Number(b.Stok_Valid_L || 0), 0);
    },
    totalLockedLiter() {
      return this.data.summary.reduce((a, b) => a + Number(b.Stok_Terblokir_Lot_L || 0), 0);
    },
    lowStockCount() {
      return this.data.summary.filter(s => ['STOCKOUT_RISK', 'REORDER_ALERT'].includes(s.Status_Stok)).length;
    },
    openAlertCount() {
      return this.data.alerts.filter(a => a.Status_Ack !== 'ACK').length;
    },
    statusBadge(st) {
      if (st === 'STOCKOUT_RISK') return 'bg-red-100 text-red-800';
      if (st === 'REORDER_ALERT') return 'bg-amber-100 text-amber-800';
      if (st === 'WATCH_LOW') return 'bg-sky-100 text-sky-800';
      return 'bg-emerald-100 text-emerald-800';
    }
  };
}
