// Diekstrak dari prototipe desain (Claude Design). REFERENSI perilaku, bukan kode produksi.
// Berisi: data seed, opsi dropdown, warna badge, fungsi Ma (status->workflow), aturan aksi per tombol.
// Kelas Component bergantung pada runtime DCLogic milik canvas; jangan diimpor langsung.
const DOCTORS = ['Dr. Andi Pratama, Sp.JP', 'Dr. Rina Mahendra, Sp.B', 'Dr. Faisal Hakim, Sp.EM', 'Dr. Maya Lestari, Sp.P'];
const HOSPITALS = ['RS Pusat Pertamina', 'RS Premier Bintaro', 'RS Siloam', 'RSUD Terdekat', 'Klinik Site Terdekat'];
const EVAC = ['Belum Dimulai', 'Menunggu Keputusan Klinis', 'Evakuasi Diminta', 'Aset Ditugaskan', 'Dalam Perjalanan', 'Pasien Dijemput', 'Tiba di Rumah Sakit', 'Serah Terima Selesai'];
const COMPANIES = ['PT Pertamina Hulu Energi', 'PT Pertamina Drilling Services', 'PT Medco Energi', 'PT Chevron Pacific Indonesia', 'PT ExxonMobil Cepu Limited', 'Contractor / Subcontractor', 'Other'];
const CLASSES = ['Trauma', 'Cardiac', 'Respiratory', 'Heat Stroke', 'Chemical Exposure', 'Burn Injury', 'Occupational Injury', 'Other'];
const FACIL = ['Offshore', 'Onshore', 'Drilling Rig', 'Production Facility', 'Support Vessel', 'Remote Camp'];
const LOCSRC = ['Browser GPS', 'Mobile Phone GPS', 'IP Location', 'Manual Input'];
const DECISIONS = ['Resolve by Alarm Center', 'Request More Information', 'Escalate to Specialist Doctor', 'Proceed to Evacuation Coordination'];
const STAGES = ['Assessment Masuk', 'Alarm Center Review', 'Clinical Decision', 'Evacuation Coordination', 'Hospital Handover', 'Closed'];
const blankReview = () => ({ classification: '', priority: '', severity: '', caseType: '', decision: '', reviewNotes: '', escalationReason: '', assignedDoctor: '', notesForDoctor: '', notesForSiteMedic: '', closureNotes: '' });
const blankClin = () => ({ clinicalNotes: '', remoteExam: '', diagnosisUtama: '', diagnosisBanding: '', riskLevel: '', emergencyClassification: '', medicationInstruction: '', dose: '', adminMethod: '', drugSafety: '', executionInstruction: '', monitoringInstruction: '', stabilizationInstruction: '', evacuationRecommendation: '', hospitalReferralRecommendation: '', priorityNotes: '', submitted: false });
const blankEvac = (st) => ({ status: st || 'Belum Dimulai', type: '', from: '', to: '', hospital: '', hospitalContact: '', eta: '', pic: '', notes: '' });
const mk = (o) => ({ source: 'Site Medic', createdBy: 'Budi Hartono', submitted: true, infoReturned: false, review: blankReview(), clinical: blankClin(), evacuation: blankEvac(), workLog: [], timeline: [], audit: [], ...o });
const SEED = () => ([
  mk({ caseNumber: 'MED-2026-000001', status: 'Escalated', workflow: 'Clinical Decision', priority: 'P1', severity: 'Kritis', classification: 'Trauma', created: '03 Des 2026, 20.29', ago: '28m lalu', sla: [12, -8, 18, 55, 115],
    patient: { name: 'Ahmad Suryanto', employeeId: 'PTM-08421', company: 'PT Pertamina Hulu Energi', age: '34', hasAllergies: 'yes', allergies: 'Penicillin', hasMedications: 'no', medications: '', pastHistory: 'Hipertensi ringan', lastMeal: '07:30 - Nasi goreng', events: 'Terjatuh dari scaffolding ketinggian ±4m saat maintenance flare stack.' },
    vital: { hr: '118', bp: '90/60', spo2: '93', rr: '26', temp: '36.8', ekg: ['ST elevation', 'Normal', 'Normal', 'Normal', 'Normal', 'Normal'] },
    geo: { siteName: 'Offshore Platform Alpha', facilityType: 'Offshore', lat: '-5.4210', lng: '112.7834', accuracy: '8m', source: 'Browser GPS', timestamp: '03 Des 2026, 20.28' },
    field: { time: '03/12/2026 20.20', condition: 'Angin kencang, deck basah', chronology: 'Pasien jatuh, sadar, nyeri dada dan tungkai.', envRisk: 'Ketinggian, angin', evacAccess: 'Helideck tersedia' },
    review: { ...blankReview(), classification: 'Trauma', priority: 'P1', severity: 'Kritis', decision: 'Escalate to Specialist Doctor', assignedDoctor: DOCTORS[0], escalationReason: 'Curiga trauma toraks, hemodinamik tidak stabil.', reviewNotes: 'Case direview, priority P1 Kritis.' },
    evacuation: blankEvac('Menunggu Keputusan Klinis'),
    workLog: [{ time: '20.30', user: 'Budi Hartono', role: 'Site Medic', type: 'Assessment Update', notes: 'Assessment awal dikirim ke Alarm Center.' }, { time: '20.54', user: 'Maya Sari', role: 'Alarm Center', type: 'Alarm Center Review', notes: 'Case direview, priority P1 Kritis. Eskalasi ke Sp.JP.' }],
    timeline: [{ time: '20.29', user: 'Budi Hartono', message: 'Emergency Case dibuat oleh Site Medic' }, { time: '20.54', user: 'Maya Sari', message: 'Case dieskalasi ke Dr. Andi Pratama, Sp.JP' }],
    audit: [{ time: '20.40', user: 'Maya Sari', role: 'alarm-center', action: 'Claim Case', field: 'status', previous: 'New', next: 'Assigned' }, { time: '20.54', user: 'Maya Sari', role: 'alarm-center', action: 'Escalate', field: 'status', previous: 'Assigned', next: 'Escalated' }] }),
  mk({ caseNumber: 'MED-2026-000002', status: 'New', workflow: 'Alarm Center Review', priority: 'P2', severity: 'Observasi', classification: 'Heat Stroke', created: '03 Des 2026, 20.59', ago: '37m lalu', sla: [-7, 15, -7, 23, 83],
    patient: { name: 'Slamet Riyadi', employeeId: 'PTM-09112', company: 'PT Pertamina Drilling Services', age: '41', hasAllergies: 'no', allergies: '', hasMedications: 'no', medications: '', pastHistory: '-', lastMeal: '12:00 - Nasi campur', events: 'Bekerja di deck terbuka selama 4 jam, pingsan sesaat.' },
    vital: { hr: '108', bp: '128/82', spo2: '97', rr: '20', temp: '38.9', ekg: ['Normal', 'Normal', 'Normal', 'Normal', 'Normal', 'Normal'] },
    geo: { siteName: 'Drilling Rig Bravo', facilityType: 'Drilling Rig', lat: '-5.5120', lng: '112.9012', accuracy: '12m', source: 'Browser GPS', timestamp: '03 Des 2026, 20.59' },
    field: { time: '03/12/2026 20.54', condition: 'Suhu ambient 38°C, humidity tinggi', chronology: 'Pasien mengeluh pusing, kemudian kolaps sesaat.', envRisk: 'Heat exposure', evacAccess: 'Helideck tersedia' },
    timeline: [{ time: '20.59', user: 'Budi Hartono', message: 'Emergency Case dibuat oleh Site Medic' }] }),
  mk({ caseNumber: 'MED-2026-000003', status: 'In Progress', workflow: 'Evacuation Coordination', priority: 'P1', severity: 'Kritis', classification: 'Cardiac', created: '03 Des 2026, 18.14', ago: '34m lalu', sla: [-20, -35, -10, 25, 65],
    patient: { name: 'Hendra Wijaya', employeeId: 'PTM-07321', company: 'PT Medco Energi', age: '52', hasAllergies: 'no', allergies: '', hasMedications: 'yes', medications: 'Aspirin', pastHistory: 'Penyakit jantung koroner', lastMeal: '17:00 - Roti', events: 'Nyeri dada kiri menjalar ke lengan, keringat dingin.' },
    vital: { hr: '124', bp: '150/95', spo2: '92', rr: '24', temp: '36.6', ekg: ['ST elevation', 'ST elevation', 'Normal', 'Normal', 'Normal', 'Normal'] },
    geo: { siteName: 'Production Facility Delta', facilityType: 'Production Facility', lat: '-6.1102', lng: '113.2201', accuracy: '10m', source: 'Mobile Phone GPS', timestamp: '03 Des 2026, 18.13' },
    field: { time: '03/12/2026 18.05', condition: 'Indoor control room', chronology: 'Nyeri dada saat shift malam.', envRisk: '-', evacAccess: 'Jalan darat 40 menit' },
    review: { ...blankReview(), classification: 'Cardiac', priority: 'P1', severity: 'Kritis', decision: 'Escalate to Specialist Doctor', assignedDoctor: DOCTORS[0] },
    clinical: { ...blankClin(), diagnosisUtama: 'STEMI anterior', riskLevel: 'High', emergencyClassification: 'Immediate', medicationInstruction: 'Aspirin loading', dose: '320 mg', adminMethod: 'Kunyah', evacuationRecommendation: 'Evakuasi segera ke RS dengan cath lab.', submitted: true },
    evacuation: { ...blankEvac('Dalam Perjalanan'), type: 'Ambulans', from: 'Production Facility Delta', to: 'RS Pusat Pertamina', hospital: 'RS Pusat Pertamina', hospitalContact: 'IGD · [nomor]', eta: '22.20', pic: 'Maya Sari' },
    timeline: [{ time: '18.14', user: 'Budi Hartono', message: 'Emergency Case dibuat oleh Site Medic' }, { time: '19.40', user: 'Dr. Andi Pratama', message: 'Clinical Decision dikirim' }, { time: '21.04', user: 'Maya Sari', message: 'Evakuasi: Dalam Perjalanan' }] }),
  mk({ caseNumber: 'MED-2026-000004', status: 'Resolved', workflow: 'Hospital Handover', priority: 'P3', severity: 'Observasi', classification: 'Occupational Injury', created: '02 Des 2026, 23.40', ago: '20j lalu', sla: [999, 999, 999, 999, 999],
    patient: { name: 'Rudi Prasetyo', employeeId: 'PTM-05510', company: 'Contractor / Subcontractor', age: '29', hasAllergies: 'no', allergies: '', hasMedications: 'no', medications: '', pastHistory: '-', lastMeal: '20:00', events: 'Tangan kiri terjepit pintu palka.' },
    vital: { hr: '88', bp: '122/80', spo2: '99', rr: '18', temp: '36.7', ekg: ['Normal', 'Normal', 'Normal', 'Normal', 'Normal', 'Normal'] },
    geo: { siteName: 'Support Vessel Merdeka', facilityType: 'Support Vessel', lat: '-5.3000', lng: '112.6000', accuracy: '15m', source: 'Manual Input', timestamp: '02 Des 2026, 23.38' },
    field: { time: '02/12/2026 23.30', condition: 'Laut tenang', chronology: 'Terjepit saat menutup palka.', envRisk: '-', evacAccess: 'Sandar di pelabuhan' },
    evacuation: { ...blankEvac('Serah Terima Selesai'), type: 'Marine Vessel', hospital: 'RSUD Terdekat' } }),
  mk({ caseNumber: 'MED-2026-000005', status: 'Closed', workflow: 'Closed', priority: 'P4', severity: 'Stabil', classification: 'Other', created: '01 Des 2026, 10.12', ago: '2h lalu', sla: [999, 999, 999, 999, 999],
    patient: { name: 'Yusuf Pranata', employeeId: 'PTM-06601', company: 'PT Pertamina Hulu Energi', age: '45', hasAllergies: 'no', allergies: '', hasMedications: 'no', medications: '', pastHistory: '-', lastMeal: '07:00', events: 'Pusing ringan setelah kurang tidur.' },
    vital: { hr: '76', bp: '118/76', spo2: '99', rr: '16', temp: '36.5', ekg: ['Normal', 'Normal', 'Normal', 'Normal', 'Normal', 'Normal'] },
    geo: { siteName: 'Remote Camp Mahakam', facilityType: 'Remote Camp', lat: '-0.5000', lng: '117.1500', accuracy: '20m', source: 'IP Location', timestamp: '01 Des 2026, 10.10' },
    field: { time: '01/12/2026 10.00', condition: 'Cerah', chronology: 'Keluhan ringan.', envRisk: '-', evacAccess: 'Jalan darat' },
    review: { ...blankReview(), decision: 'Resolve by Alarm Center', closureNotes: 'Istirahat, observasi oleh Site Medic.' } })
]);
const PRI = { P1: ['P1 Critical', '#DC2626', '#FFFFFF', '#DC2626'], P2: ['P2 High', '#EA580C', '#FFFFFF', '#EA580C'], P3: ['P3 Medium', '#FACC15', '#422006', '#EAB308'], P4: ['P4 Low', '#CBD5E1', '#1E293B', '#94A3B8'] };
const SEV = { Kritis: ['#FEE2E2', '#B91C1C'], Observasi: ['#FEF3C7', '#92400E'], Stabil: ['#DCFCE7', '#166534'] };
const STC = { 'New': ['#DBEAFE', '#1E40AF'], 'Assigned': ['#EDE9FE', '#5B21B6'], 'Pending Information': ['#FEF3C7', '#92400E'], 'Info Returned': ['#CCFBF1', '#115E59'], 'Escalated': ['#FEE2E2', '#B91C1C'], 'In Progress': ['#FEF9C3', '#854D0E'], 'Resolved': ['#DCFCE7', '#166534'], 'Closed': ['#E2E8F0', '#334155'] };
const Ma = (st, wf) => ({ 'New': 'Assessment Masuk', 'Pending Information': 'Assessment Masuk', 'Assigned': 'Alarm Center Review', 'Escalated': 'Clinical Decision', 'In Progress': wf === 'Hospital Handover' ? 'Hospital Handover' : 'Evacuation Coordination', 'Resolved': (wf === 'Assessment Masuk' || wf === 'Alarm Center Review') ? 'Alarm Center Review' : 'Hospital Handover', 'Closed': 'Closed' }[st] || wf);
const getP = (o, p) => p.split('.').reduce((a, k) => (a == null ? '' : a[k]), o);
const setP = (o, p, v) => { const ks = p.split('.'); const r = { ...o }; let cur = r; for (let i = 0; i < ks.length - 1; i++) { cur[ks[i]] = { ...cur[ks[i]] }; cur = cur[ks[i]]; } cur[ks[ks.length - 1]] = v; return r; };
let CLOCK = 51;
const now = () => '21.' + String((CLOCK = (CLOCK + 1) % 60)).padStart(2, '0');

class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = { screen: 'roles', role: 'site', cases: SEED(), sel: { site: 'MED-2026-000001', alarm: null, doctor: null }, smChip: 'All', fStatus: 'All', fSort: 'Priority', quick: null, search: '', tab: { alarm: 'Summary', doctor: 'Patient Summary' }, toast: null, toastKind: 'ok', toastTo: null, wlDraft: '', wlType: 'Alarm Center Review' };
  }
  who() { return { site: ['Budi Hartono', 'Site Medic', 'site-medic'], alarm: ['Maya Sari', 'Alarm Center', 'alarm-center'], doctor: ['Dr. Faisal Hakim', 'Dokter Spesialis', 'doctor'] }[this.state.role]; }
  apply(id, fn, extra) { this.setState({ cases: this.state.cases.map(c => c.caseNumber === id ? fn(c) : c), ...(extra || {}) }); }
  act(id, patch, o) {
    const [user, roleLabel, role] = this.who(); const t = now();
    this.apply(id, c => {
      const n = { ...c, ...patch, ago: 'baru saja' };
      if (patch.status && !patch.workflow) n.workflow = Ma(patch.status, c.workflow);
      if (o.tl) n.timeline = c.timeline.concat([{ time: t, user, message: o.tl }]);
      if (o.wl) n.workLog = c.workLog.concat([{ time: t, user, role: roleLabel, type: o.wl[0], notes: o.wl[1] }]);
      if (o.audit) n.audit = c.audit.concat([{ time: t, user, role, action: o.audit, field: o.field || 'status', previous: o.prev != null ? o.prev : c.status, next: o.next != null ? o.next : (patch.status || c.status) }]);
      return n;
    }, o.extra);
  }
  toast(msg, kind, to) { return { toast: msg, toastKind: kind || 'ok', toastTo: to || null }; }
  renderVals() {
    const s = this.state; const [uName, uRole] = this.who();
    const decorate = (c) => {
      const p = PRI[c.priority] || PRI.P3; const v = SEV[c.severity] || SEV.Observasi;
      const stLabel = c.infoReturned && c.status === 'New' ? 'Info Returned' : c.status;
      const st = STC[stLabel];
      const breach = c.status !== 'Closed' && c.status !== 'Resolved' && c.sla.slice(0, 4).some(x => x < 0);
      const slaChips = ['Response', 'Review', 'Decision', 'Evac', 'Handover'].map((k, i) => { const m = c.sla[i]; const done = m >= 999 || c.status === 'Closed' || c.status === 'Resolved'; return { label: k + ': ' + (done ? 'Selesai' : m < 0 ? 'Breached ' + (-m) + 'm' : m + 'm left'), bg: done ? '#DCFCE7' : m < 0 ? '#FEE2E2' : '#E0F2FE', fg: done ? '#166534' : m < 0 ? '#B91C1C' : '#075985' }; });
      const vit = [['HR', c.vital.hr], ['BP', c.vital.bp], ['SPO2', c.vital.spo2], ['RR', c.vital.rr], ['TEMP', c.vital.temp]].map(([k, x]) => ({ k, v: x || '—' }));
      return { ...c, priorityLabel: p[0], pBg: p[1], pFg: p[2], edgeColor: p[3], vBg: v[0], vFg: v[1], statusLabel: stLabel, statusShort: stLabel === 'In Progress' ? 'In prog.' : stLabel, sBg: st[0], sFg: st[1], breach, breachFg: breach ? '#B91C1C' : '#475569', slaChips, vit, ekg: c.vital.ekg.map((e, i) => 'Ch' + (i + 1) + ': ' + (e || '—')).join(' · '), patientLine: (c.patient.name || 'Untitled patient') + ' · ' + (c.geo.siteName || 'No site yet'), doctorName: c.review.assignedDoctor || '—', wl: c.workLog, noWl: c.workLog.length === 0, tl: c.timeline, editable: c.status === 'Pending Information' || (c.status === 'New' && c.workflow === 'Assessment Masuk') };
    };
    const cases = s.cases.map(decorate);
    const toastC = { ok: ['#DCFCE7', '#86EFAC', '#14532D'], err: ['#FEE2E2', '#FCA5A5', '#7F1D1D'], info: ['#E0F2FE', '#7DD3FC', '#0C4A6E'] }[s.toastKind];
    const go = (screen, role) => () => this.setState({ screen, role: role || s.role, toast: null });
    const goTo = (role, id, tab) => () => this.setState({ screen: role, role, toast: null, sel: { ...s.sel, [role]: id }, tab: tab ? { ...s.tab, [role]: tab } : s.tab });
    const opt = (arr, ph) => (ph ? [{ v: '', l: ph }] : []).concat(arr.map(x => (typeof x === 'string' ? { v: x, l: x } : x)));
    const F = (c, path, label, kind, o) => { o = o || {}; const id = 'f-' + path.replace(/\./g, '-'); const v = getP(c, path); return { id, label, v: v == null ? '' : String(v), ph: o.ph || '', opts: o.opts || [], col: o.col || 'auto', isIn: kind === 'in', isTa: kind === 'ta', isSel: kind === 'sel', ro: !!o.ro, ch: (e) => { const val = e.target.value; this.apply(c.caseNumber, x => setP(x, path, val)); } }; };

    // ---------- nav ----------
    const cnt = (fn) => cases.filter(fn).length;
    const navItem = (label, screen, role, badge) => { const on = s.screen === screen; return { label, cur: on ? 'page' : 'false', fw: on ? '600' : '500', bg: on ? '#0F5F58' : 'transparent', fg: on ? '#fff' : '#1E293B', hasBadge: !!badge, badge, bBg: on ? '#fff' : '#0F5F58', bFg: on ? '#0F5F58' : '#fff', go: go(screen, role) }; };
    const nav = [
      { group: 'WORKSPACE', items: [navItem('Roles', 'roles'), navItem('Monitor', 'monitor')] },
      { group: 'CLINICAL OPS', items: [navItem('Site Medic', 'site', 'site', cnt(c => c.status === 'Pending Information')), navItem('Alarm Center', 'alarm', 'alarm', cnt(c => c.submitted && (c.status === 'New' || c.status === 'Assigned'))), navItem('Doctor', 'doctor', 'doctor', cnt(c => c.status === 'Escalated'))] },
      { group: 'SYSTEM', items: [navItem('Reports', 'reports'), navItem('Admin', 'admin')] }
    ];
    const titles = { roles: 'Role Switcher', monitor: 'Patient Monitor', site: 'Site Medic Workspace', alarm: 'Emergency Medical Incident Console', doctor: 'Medical Decision Workspace', reports: 'Laporan', admin: 'Administrasi' };
    const RC = [['SM', '01', 'FIELD INTAKE', 'Site Medic', 'Assessment awal di lokasi kerja — triage, vital, dan eskalasi pertama.', 'Budi Hartono', 'site', 'linear-gradient(150deg,#0B4A45,#13806F)'], ['AC', '02', 'OPS CONSOLE', 'Alarm Center', 'Helpdesk medis tingkat satu — review, prioritas, dan koordinasi incident.', 'Maya Sari', 'alarm', 'linear-gradient(150deg,#0B3B57,#0E6475)'], ['DR', '03', 'CLINICAL DECISION', 'Dokter Spesialis', 'Keputusan klinis untuk case yang dieskalasi dari Alarm Center.', 'Dr. Faisal Hakim', 'doctor', 'linear-gradient(150deg,#1D4A2C,#2F6B3C)']];
    const roleCards = RC.map(([abbr, no, stage, name, desc, user, role, bg]) => { const act = s.role === role; return { abbr, no, stage, name, desc, user, bg, ring: act ? '0 0 0 3px #5EEAD4' : 'none', btn: act ? '✓ Active' : 'Enter →', enter: go(role, role) }; });

    // ---------- steps ----------
    const stepsFor = (c) => { const idx = c ? STAGES.indexOf(c.workflow) : 0; return STAGES.map((label, i) => ({ label, bg: i === idx ? '#2563EB' : 'transparent', fg: i === idx ? '#fff' : i < idx ? '#1D4ED8' : '#64748B' })); };

    // ---------- site medic ----------
    const smFilters = { All: () => true, Editable: c => c.editable, Pending: c => !c.editable && c.status !== 'Resolved' && c.status !== 'Closed', Locked: c => c.status === 'Resolved' || c.status === 'Closed' };
    const smRows = cases.filter(smFilters[s.smChip]).map(c => ({ ...c, on: c.caseNumber === s.sel.site, rowBg: c.caseNumber === s.sel.site ? '#EAF6F2' : '#fff', edge: c.edgeColor, editLabel: c.editable ? 'Editable' : 'Locked', pick: () => this.setState({ sel: { ...s.sel, site: c.caseNumber }, toast: null }) }));
    const sc = s.screen === 'site' ? cases.find(c => c.caseNumber === s.sel.site) : null;
    let sm = { count: cases.length, rows: smRows, chips: Object.keys(smFilters).map(k => ({ label: k, on: s.smChip === k, bg: s.smChip === k ? '#0F5F58' : '#fff', fg: s.smChip === k ? '#fff' : '#1E293B', bd: s.smChip === k ? '#0F5F58' : '#CFDDD8', pick: () => this.setState({ smChip: k }) })) };
    if (sc) {
      const ro = !sc.editable;
      sm = { ...sm, ro, locked: ro, pending: sc.status === 'Pending Information', mode: ro ? 'Read-only' : 'Editable', kind: sc.submitted ? 'Existing case' : 'New draft', canDelete: true,
        meta: [{ k: 'Source', v: sc.source }, { k: 'Created by', v: sc.createdBy }, { k: 'Classification', v: sc.classification }, { k: 'Created at', v: sc.created }],
        sample: [F(sc, 'patient.name', 'Nama Karyawan', 'in', { ro }), F(sc, 'patient.employeeId', 'Nomor Induk Pekerja', 'in', { ro }), F(sc, 'patient.company', 'Company', 'sel', { ro, col: '1 / -1', opts: opt(COMPANIES, 'Pilih company…') }), F(sc, 'patient.age', 'Usia', 'in', { ro }), F(sc, 'patient.lastMeal', 'Last Meal', 'in', { ro }), F(sc, 'patient.hasAllergies', 'Allergies', 'sel', { ro, opts: opt([{ v: 'yes', l: 'Ya' }, { v: 'no', l: 'Tidak' }], 'Pilih…') }), F(sc, 'patient.allergies', 'Detail alergi', 'in', { ro: ro || sc.patient.hasAllergies !== 'yes' }), F(sc, 'patient.hasMedications', 'Medications', 'sel', { ro, opts: opt([{ v: 'yes', l: 'Ya' }, { v: 'no', l: 'Tidak' }], 'Pilih…') }), F(sc, 'patient.medications', 'Detail obat', 'in', { ro: ro || sc.patient.hasMedications !== 'yes' }), F(sc, 'patient.pastHistory', 'Past Medical History', 'ta', { ro, col: '1 / -1' }), F(sc, 'patient.events', 'Events / Kronologi / Mekanisme Trauma', 'ta', { ro, col: '1 / -1' })],
        geo: [F(sc, 'geo.siteName', 'Nama Lokasi / Site Name', 'in', { ro }), F(sc, 'geo.facilityType', 'Jenis Fasilitas', 'sel', { ro, opts: opt(FACIL, 'Pilih...') }), F(sc, 'geo.source', 'Location Source', 'sel', { ro, opts: opt(LOCSRC, 'Pilih...') }), F(sc, 'geo.lat', 'GPS Latitude', 'in', { ro }), F(sc, 'geo.lng', 'GPS Longitude', 'in', { ro }), F(sc, 'geo.accuracy', 'Location Accuracy', 'in', { ro }), F(sc, 'geo.timestamp', 'Location Timestamp', 'in', { ro })],
        field: [F(sc, 'field.time', 'Waktu Kejadian', 'in', { ro }), F(sc, 'field.condition', 'Kondisi Lapangan', 'in', { ro }), F(sc, 'field.chronology', 'Tambahan Kronologi', 'ta', { ro, col: '1 / -1' }), F(sc, 'field.envRisk', 'Risiko Lingkungan', 'in', { ro }), F(sc, 'field.evacAccess', 'Akses Evakuasi', 'in', { ro })],
        locate: () => this.apply(sc.caseNumber, x => ({ ...x, geo: { ...x.geo, lat: '-5.4800', lng: '112.8100', accuracy: '10m', source: 'Browser GPS', timestamp: '03 Des 2026, ' + now() } })),
        save: () => this.act(sc.caseNumber, {}, { wl: ['Assessment Update', 'Draft disimpan.'], extra: this.toast('Draft tersimpan.') }),
        del: () => this.setState({ cases: s.cases.filter(x => x.caseNumber !== sc.caseNumber), sel: { ...s.sel, site: null }, ...this.toast('Case dihapus.', 'info') }),
        submit: () => {
          if (!sc.patient.name || !sc.geo.siteName) { this.setState(this.toast('Lengkapi Nama Karyawan dan Nama Lokasi sebelum submit.', 'err')); return; }
          const resub = sc.status === 'Pending Information';
          this.act(sc.caseNumber, { status: 'New', workflow: 'Alarm Center Review', submitted: true, infoReturned: resub }, { tl: resub ? 'Site Medic mengirim informasi tambahan' : 'Assessment dikirim ke Alarm Center', wl: ['Assessment Update', resub ? 'Informasi tambahan dikirim ke Alarm Center.' : 'Assessment awal dikirim ke Alarm Center.'], audit: resub ? 'Resubmit Assessment' : 'Update Status', extra: this.toast('Update dikirim ke Alarm Center.', 'ok', { role: 'alarm', id: sc.caseNumber, label: 'Buka sebagai Alarm Center' }) });
        } };
    }
    const newCase = () => { const n = 'MED-2026-' + String(Math.max(0, ...s.cases.map(x => parseInt(x.caseNumber.split('-').pop(), 10))) + 1).padStart(6, '0'); const c = mk({ caseNumber: n, status: 'New', workflow: 'Assessment Masuk', submitted: false, priority: 'P3', severity: 'Observasi', classification: 'Trauma', created: '03 Des 2026, ' + now(), ago: 'baru saja', sla: [30, 15, 30, 60, 120], patient: { name: '', employeeId: '', company: '', age: '', hasAllergies: '', allergies: '', hasMedications: '', medications: '', pastHistory: '', lastMeal: '', events: '' }, vital: { hr: '', bp: '', spo2: '', rr: '', temp: '', ekg: ['', '', '', '', '', ''] }, geo: { siteName: '', facilityType: '', lat: '', lng: '', accuracy: '', source: '', timestamp: '' }, field: { time: '', condition: '', chronology: '', envRisk: '', evacAccess: '' }, timeline: [{ time: now(), user: 'Budi Hartono', message: 'Emergency Case dibuat oleh Site Medic' }] }); this.setState({ cases: [c].concat(s.cases), sel: { ...s.sel, site: n }, smChip: 'All', ...this.toast('Draft ' + n + ' dibuat.', 'info') }); };

    // ---------- console (alarm / doctor) ----------
    const isAlarm = s.screen === 'alarm', isDoctor = s.screen === 'doctor', isConsole = isAlarm || isDoctor;
    const ws = s.screen;
    const PR = { P1: 0, P2: 1, P3: 2, P4: 3 }, SV = { Kritis: 0, Observasi: 1, Stabil: 2 };
    const statusOpts = ['All', 'New', 'Need Review', 'Info Returned', 'Pending Information', 'Escalated', 'In Progress', 'Evacuation', 'Resolved', 'Closed', 'SLA Breach', 'Critical'];
    const SF = { 'All': () => true, 'New': c => c.status === 'New' && !c.infoReturned, 'Need Review': c => c.status === 'New' || c.status === 'Assigned', 'Info Returned': c => c.infoReturned, 'Pending Information': c => c.status === 'Pending Information', 'Escalated': c => c.status === 'Escalated', 'In Progress': c => c.status === 'In Progress', 'Evacuation': c => c.status === 'In Progress' && c.workflow === 'Evacuation Coordination', 'Resolved': c => c.status === 'Resolved', 'Closed': c => c.status === 'Closed', 'SLA Breach': c => c.breach, 'Critical': c => (c.priority === 'P1' || c.severity === 'Kritis') && !c.clinical.submitted };
    let base = isDoctor ? cases.filter(c => c.review.assignedDoctor && (c.status === 'Escalated' || c.status === 'In Progress')) : cases.filter(c => c.submitted);
    const qs = s.search.trim().toLowerCase();
    let rowsData = base.filter(c => !qs || (c.patient.name + ' ' + c.caseNumber + ' ' + c.geo.siteName).toLowerCase().includes(qs));
    if (isAlarm) { rowsData = rowsData.filter(SF[s.fStatus] || SF.All); if (s.quick) rowsData = rowsData.filter(SF[s.quick]); }
    const sorters = { Priority: (a, b) => PR[a.priority] - PR[b.priority], Severity: (a, b) => SV[a.severity] - SV[b.severity], SLA: (a, b) => Math.min(...a.sla) - Math.min(...b.sla), Newest: (a, b) => b.caseNumber.localeCompare(a.caseNumber), Oldest: (a, b) => a.caseNumber.localeCompare(b.caseNumber) };
    rowsData = rowsData.slice().sort(sorters[s.fSort]);
    const selId = s.sel[ws];
    const openCase = (c) => () => {
      if (isAlarm && c.status === 'New') {
        const ir = c.infoReturned;
        this.act(c.caseNumber, { status: 'Assigned', workflow: 'Alarm Center Review', infoReturned: false }, { tl: ir ? 'Alarm Center menerima update dari Site Medic' : 'Alarm Center membuka case (New → Assigned)', audit: ir ? 'Acknowledge Info Return' : 'Claim Case', prev: 'New', next: 'Assigned', extra: { sel: { ...s.sel, alarm: c.caseNumber }, ...this.toast('Case di-claim (Assigned).') } });
      } else this.setState({ sel: { ...s.sel, [ws]: c.caseNumber }, toast: null });
    };
    const qRows = rowsData.map(c => ({ ...c, on: c.caseNumber === selId, rowBg: c.caseNumber === selId ? '#EAF6F2' : '#fff', bd: c.caseNumber === selId ? '#5FB5A3' : '#E2EEEA', edge: c.edgeColor, pick: openCase(c) }));
    const quickDefs = ['Need Review', 'Critical', 'Info Returned', 'SLA Breach'];
    const q = { title: isDoctor ? 'Escalated queue' : 'Case queue', count: base.length, rows: qRows, empty: qRows.length === 0, statusOpts, empty2: isDoctor ? 'Pilih case dari antrian, atau tunggu eskalasi dari Alarm Center.' : 'Pilih incident dari antrian untuk membuka Emergency Case workspace.',
      chips: quickDefs.map(k => ({ label: k, n: base.filter(SF[k]).length, on: s.quick === k, bg: s.quick === k ? '#0F5F58' : '#fff', fg: s.quick === k ? '#fff' : '#1E293B', bd: s.quick === k ? '#0F5F58' : '#CFDDD8', pick: () => this.setState({ quick: s.quick === k ? null : k }) })) };
    const c = isConsole ? base.find(x => x.caseNumber === selId) : (sc || null);

    const ALARM_TABS = ['Summary', 'Assessment', 'Alarm Center Review', 'Clinical Decision', 'Evacuation & Referral', 'Medical Work Log', 'Timeline', 'Audit Trail', 'Final Report', 'Executive View'];
    const DOC_TABS = ['Patient Summary', 'Assessment', 'Vital Sign & EKG', 'Telemedicine', 'Clinical Decision', 'Medical Work Log'];
    const tabName = isConsole ? s.tab[ws] : '';
    const tabs = (isDoctor ? DOC_TABS : ALARM_TABS).map(t => ({ label: t, on: tabName === t, bd: tabName === t ? '#0F5F58' : 'transparent', fg: tabName === t ? '#0F5F58' : '#334155', pick: () => this.setState({ tab: { ...s.tab, [ws]: t } }) }));
    const setTab = (t) => () => this.setState({ tab: { ...s.tab, [ws]: t } });
    const T = { kv: false, todoMon: false, vit: false, form: false, map: false, msg: false, table: false, addLog: false, timeline: false, report: false, exec: false };
    let kvCards = [], formFields = [], formBtns = [], formTitle = '', formHint = '', tabMsg = '', tbl = { title: '', head: [], rows: [], empty: false, emptyText: '' }, report = [], todoTitle = '';
    const B = (label, run, kind, off) => ({ label, run, off: !!off, bg: kind === 'p' ? '#0F5F58' : '#fff', fg: kind === 'p' ? '#fff' : kind === 'd' ? '#B91C1C' : '#0F172A', bd: kind === 'p' ? '#0F5F58' : kind === 'd' ? '#F3B4B4' : '#CFDDD8' });
    let w = { eyebrow: '', hasPrimary: false, primary: null, primaryLabel: '' };

    if (c && isConsole) {
      const id = c.caseNumber;
      const sampleKv = [['Nama', c.patient.name], ['NIP', c.patient.employeeId], ['Company', c.patient.company], ['Usia', c.patient.age], ['Allergies', c.patient.hasAllergies === 'yes' ? 'Ya · ' + c.patient.allergies : 'Tidak'], ['Medications', c.patient.hasMedications === 'yes' ? 'Ya · ' + c.patient.medications : 'Tidak'], ['Past History', c.patient.pastHistory || '-'], ['Last Meal', c.patient.lastMeal], ['Events', c.patient.events]];
      const geoKv = [['Site', c.geo.siteName], ['Fasilitas', c.geo.facilityType], ['Latitude', c.geo.lat], ['Longitude', c.geo.lng], ['Accuracy', c.geo.accuracy], ['Source', c.geo.source], ['Timestamp', c.geo.timestamp]];
      const fieldKv = [['Waktu Kejadian', c.field.time], ['Kondisi Lapangan', c.field.condition], ['Kronologi', c.field.chronology], ['Risiko Lingkungan', c.field.envRisk], ['Akses Evakuasi', c.field.evacAccess]];
      const K = (title, rows) => ({ title, rows: rows.map(([k, v]) => ({ k, v: v || '—' })) });
      const ro = c.status === 'Closed';
      if (isAlarm) {
        w.eyebrow = 'EMERGENCY CASE';
        const La = c.status === 'Closed' ? ['Case closed', null] : c.status === 'New' ? ['Start review (claim)', openCase(c)] : (c.status === 'Assigned' || c.infoReturned) ? ['Apply review decision', setTab('Alarm Center Review')] : c.status === 'Pending Information' ? ['Waiting on Site Medic', null] : c.status === 'Escalated' ? ['Open Doctor workspace', goTo('doctor', id, 'Clinical Decision')] : c.status === 'In Progress' ? ['Coordinate evacuation', setTab('Evacuation & Referral')] : c.status === 'Resolved' ? ['Close case', setTab('Alarm Center Review')] : ['Review case', null];
        w.primaryLabel = La[0]; w.primary = La[1]; w.hasPrimary = !!La[1];
        if (tabName === 'Summary') { T.kv = true; kvCards = [K('Emergency Case Information', [['Case Number', id], ['Patient', c.patient.name + ' · ' + c.patient.employeeId], ['Location', c.geo.siteName + ' · ' + c.geo.facilityType], ['Priority', c.priorityLabel], ['Severity', c.severity], ['Classification', c.classification], ['Status', c.statusLabel], ['Assigned Doctor', c.doctorName], ['Created', c.created], ['Updated', c.ago]]), K('Incident Metadata', [['Source', c.source], ['Channel', 'MEDSA Web (Site Medic)'], ['Location Source', c.geo.source], ['Owner', 'Alarm Center'], ['Assigned Team', c.review.assignedDoctor ? 'Doctor + Alarm Center' : 'Alarm Center'], ['Current Status', c.statusLabel], ['Medical Workflow', c.workflow], ['Evacuation', c.evacuation.status], ['Hospital', c.evacuation.hospital]])]; }
        if (tabName === 'Assessment') { T.todoMon = true; todoTitle = 'Live Patient Monitor feed'; T.vit = true; T.kv = true; kvCards = [K('Patient / SAMPLE History', sampleKv), K('GPS Location', geoKv), K('Field Situation', fieldKv), K('Attachments', [['Lampiran', 'Belum ada lampiran.']])]; }
        if (tabName === 'Alarm Center Review') {
          T.form = true; formTitle = 'Alarm Center Review';
          const r = { ro: ro || c.status === 'New' };
          formFields = [F(c, 'review.classification', 'Classification', 'sel', { ...r, opts: opt(CLASSES, 'Pilih...') }), F(c, 'review.priority', 'Priority', 'sel', { ...r, opts: opt(['P1', 'P2', 'P3', 'P4'], 'Pilih...') }), F(c, 'review.severity', 'Severity', 'sel', { ...r, opts: opt(['Stabil', 'Observasi', 'Kritis'], 'Pilih...') }), F(c, 'review.caseType', 'Case Type', 'in', r), F(c, 'review.assignedDoctor', 'Assigned Doctor', 'sel', { ...r, opts: opt(DOCTORS, 'Pilih dokter...') }), F(c, 'review.decision', 'Alarm Center Decision', 'sel', { ...r, opts: opt(DECISIONS, 'Pilih...') }), F(c, 'review.reviewNotes', 'Review Notes', 'ta', { ...r, col: '1 / -1' }), F(c, 'review.escalationReason', 'Escalation Reason', 'ta', { ...r, col: '1 / -1' }), F(c, 'review.notesForDoctor', 'Notes for Doctor', 'ta', r), F(c, 'review.notesForSiteMedic', 'Notes for Site Medic', 'ta', r), F(c, 'review.closureNotes', 'Closure Notes', 'ta', r)];
          const canDecide = c.status === 'Assigned' || c.status === 'In Progress';
          const syncReview = (x) => { const rv = x.review; return { ...x, classification: rv.classification || x.classification, priority: rv.priority || x.priority, severity: rv.severity || x.severity }; };
          const dec = (name, patch, msg, extraTo) => () => { this.apply(id, syncReview); this.act(id, { ...patch, review: { ...c.review, decision: name } }, { tl: msg, wl: ['Alarm Center Review', msg], audit: 'Alarm Decision', extra: this.toast('Keputusan diterapkan: ' + name, 'ok', extraTo) }); };
          formBtns = [
            B('Save Review', () => { this.apply(id, syncReview); this.act(id, {}, { wl: ['Alarm Center Review', c.review.reviewNotes || 'Review disimpan.'], extra: this.toast('Review tersimpan.') }); }, 's', ro),
            B('Resolve by Alarm Center', dec('Resolve by Alarm Center', { status: 'Resolved', workflow: 'Alarm Center Review' }, 'Case diselesaikan oleh Alarm Center (Resolved)'), 's', !(canDecide || c.status === 'Escalated')),
            B('Request More Information', dec('Request More Information', { status: 'Pending Information' }, 'Alarm Center meminta informasi tambahan (Pending Information)', { role: 'site', id, label: 'Buka sebagai Site Medic' }), 's', !canDecide),
            B('Escalate to Doctor', () => { if (!c.review.assignedDoctor) { this.setState(this.toast('Pilih dokter di field Assigned Doctor sebelum Escalate.', 'err')); return; } dec('Escalate to Specialist Doctor', { status: 'Escalated', evacuation: { ...c.evacuation, status: c.evacuation.status === 'Belum Dimulai' ? 'Menunggu Keputusan Klinis' : c.evacuation.status } }, 'Case dieskalasi ke ' + c.review.assignedDoctor, { role: 'doctor', id, label: 'Buka sebagai Dokter' })(); }, 's', !canDecide),
            B('Proceed to Evacuation', dec('Proceed to Evacuation Coordination', { status: 'In Progress', workflow: 'Evacuation Coordination', evacuation: { ...c.evacuation, status: (c.evacuation.status === 'Belum Dimulai' || c.evacuation.status === 'Menunggu Keputusan Klinis') ? 'Evakuasi Diminta' : c.evacuation.status } }, 'Alarm Center melanjutkan ke Evacuation Coordination'), 's', !canDecide),
            B('Close Case', () => this.act(id, { status: 'Closed', workflow: 'Closed' }, { tl: 'Case ditutup (Closed)', wl: ['Closure', c.review.closureNotes || 'Case ditutup.'], audit: 'Close Case', extra: this.toast('Case ditutup.') }), 'd', c.status !== 'Resolved')
          ];
          formHint = c.status === 'New' ? 'Klik "Start review (claim)" untuk mengambil case sebelum review.' : 'Pilih dokter di field Assigned Doctor sebelum Escalate. Serah terima RS ada di tab Evacuation. Telemedicine belum tersedia di versi ini.';
        }
        if (tabName === 'Clinical Decision') { if (!c.clinical.submitted) { T.msg = true; tabMsg = c.status === 'Escalated' ? 'Menunggu keputusan dari ' + c.doctorName + '.' : 'Clinical Decision belum diperlukan.'; } else { T.kv = true; const cl = c.clinical; kvCards = [K('Diagnosis', [['Diagnosis Utama', cl.diagnosisUtama], ['Diagnosis Banding', cl.diagnosisBanding], ['Risk Level', cl.riskLevel], ['Emergency Classification', cl.emergencyClassification], ['Clinical Notes', cl.clinicalNotes], ['Remote Examination', cl.remoteExam]]), K('Instruksi dan rekomendasi', [['Medication', cl.medicationInstruction], ['Dose', cl.dose], ['Administration', cl.adminMethod], ['Drug Safety', cl.drugSafety], ['Execution', cl.executionInstruction], ['Monitoring', cl.monitoringInstruction], ['Stabilization', cl.stabilizationInstruction], ['Evacuation Recommendation', cl.evacuationRecommendation], ['Hospital Referral', cl.hospitalReferralRecommendation], ['Priority Notes', cl.priorityNotes]])]; } }
        if (tabName === 'Evacuation & Referral') {
          T.form = true; T.map = true; formTitle = 'Evacuation Coordination';
          const r = { ro };
          formFields = [F(c, 'evacuation.status', 'Evacuation Status', 'sel', { ...r, opts: opt(EVAC) }), F(c, 'evacuation.type', 'Evacuation Type', 'sel', { ...r, opts: opt(['Ambulans', 'Helikopter', 'Marine Vessel'], 'Pilih...') }), F(c, 'evacuation.from', 'Evacuation From', 'in', r), F(c, 'evacuation.to', 'Evacuation To', 'in', r), F(c, 'evacuation.hospital', 'Hospital Destination', 'sel', { ...r, opts: opt(HOSPITALS, 'Pilih rumah sakit...') }), F(c, 'evacuation.hospitalContact', 'Hospital Contact', 'in', r), F(c, 'evacuation.eta', 'ETA', 'in', r), F(c, 'evacuation.pic', 'Evacuation PIC', 'in', r), F(c, 'evacuation.notes', 'Coordination Notes', 'ta', { ...r, col: '1 / -1' })];
          const req = (t) => () => this.act(id, { evacuation: { ...c.evacuation, type: t } }, { wl: ['Evacuation Coordination', 'Request ' + t], extra: this.toast('Request ' + t + ' dicatat.') });
          formBtns = [B('Request Ambulans', req('Ambulans'), 's', ro), B('Request Helikopter', req('Helikopter'), 's', ro), B('Request Marine Vessel', req('Marine Vessel'), 's', ro),
            B('Update Evacuation Status', () => { const ev = c.evacuation.status; const late = ['Pasien Dijemput', 'Tiba di Rumah Sakit'].includes(ev); this.act(id, late && c.status === 'In Progress' ? { workflow: 'Hospital Handover' } : {}, { tl: 'Evakuasi: ' + ev, wl: ['Evacuation Coordination', 'Status evakuasi: ' + ev], audit: 'Update Evacuation', field: 'evacuation.status', prev: '', next: ev, extra: this.toast('Evakuasi diperbarui.') }); }, 'p', ro),
            B('Confirm Hospital Handover', () => this.act(id, { status: 'Resolved', workflow: 'Hospital Handover', evacuation: { ...c.evacuation, status: 'Serah Terima Selesai' } }, { tl: 'Serah terima RS dikonfirmasi', wl: ['Hospital Handover', 'Pasien diserahterimakan ke ' + (c.evacuation.hospital || 'RS')], audit: 'Update Status', extra: this.toast('Serah terima RS dikonfirmasi.') }), 's', ro || c.status !== 'In Progress')];
        }
        if (tabName === 'Medical Work Log') { T.table = true; T.addLog = true; tbl = { title: 'Medical Work Log', head: ['Timestamp', 'User', 'Role', 'Type', 'Notes'], rows: c.workLog.map(x => [x.time, x.user, x.role, x.type, x.notes]), empty: c.workLog.length === 0, emptyText: 'Belum ada work log.' }; }
        if (tabName === 'Timeline') T.timeline = true;
        if (tabName === 'Audit Trail') { T.table = true; tbl = { title: 'Audit Trail', head: ['Timestamp', 'User', 'Role', 'Action', 'Field', 'Previous', 'New', 'IP', 'Device'], rows: c.audit.map(x => [x.time, x.user, x.role, x.action, x.field, x.previous || '—', x.next, '—', '—']), empty: c.audit.length === 0, emptyText: 'Belum ada audit.' }; }
        if (tabName === 'Final Report') { if (c.status !== 'Resolved' && c.status !== 'Closed') { T.msg = true; tabMsg = 'Final Report hanya dapat dibuat setelah case Resolved atau Closed.'; } else { T.report = true; report = [K('1. Executive Summary', [['Ringkasan', 'Emergency case ' + id + ' untuk ' + c.patient.name + ' (' + c.classification + ') di ' + c.geo.siteName + ' — ' + c.severity + ', ' + c.priority + '. Status akhir: ' + c.status + '.']]), K('2. Emergency Case Information', [['Case Number', id], ['Priority', c.priority], ['Severity', c.severity], ['Classification', c.classification]]), K('3. Patient Information', [['Nama', c.patient.name], ['NIP', c.patient.employeeId], ['Usia', c.patient.age]]), K('4. Medical Assessment', [['Kronologi', c.patient.events]]), K('5. Vital Sign', c.vit.map(v => [v.k, v.v])), K('6. GPS Location & Field Situation', [['Site', c.geo.siteName], ['Koordinat', c.geo.lat + ', ' + c.geo.lng], ['Kondisi', c.field.condition]]), K('7. Alarm Center Review', [['Decision', c.review.decision], ['Review Notes', c.review.reviewNotes]]), K('8. Clinical Decision', [['Diagnosis', c.clinical.diagnosisUtama], ['Risk', c.clinical.riskLevel]]), K('9. Medication Instruction', [['Medication', c.clinical.medicationInstruction], ['Dose', c.clinical.dose]]), K('10. Execution Instruction', [['Execution', c.clinical.executionInstruction]]), K('11. Evacuation Summary', [['Type', c.evacuation.type], ['Status', c.evacuation.status]]), K('12. Hospital Referral', [['Hospital', c.evacuation.hospital], ['Closure Notes', c.review.closureNotes]])]; } }
        if (tabName === 'Executive View') T.exec = true;
      }
      if (isDoctor) {
        w.eyebrow = 'CLINICAL DECISION';
        w.hasPrimary = c.status === 'Escalated' && tabName !== 'Clinical Decision'; w.primaryLabel = 'Isi Clinical Decision'; w.primary = setTab('Clinical Decision');
        if (tabName === 'Patient Summary') { T.kv = true; kvCards = [K('Patient Summary', [['Nama', c.patient.name], ['NIP', c.patient.employeeId], ['Company', c.patient.company], ['Usia', c.patient.age], ['Kronologi', c.patient.events], ['Alergi', c.patient.hasAllergies === 'yes' ? c.patient.allergies : 'Tidak'], ['Obat', c.patient.hasMedications === 'yes' ? c.patient.medications : 'Tidak'], ['Riwayat', c.patient.pastHistory || '-'], ['Lokasi', c.geo.siteName + ' · ' + c.geo.facilityType]]), K('Escalation context', [['Notes dari Alarm Center', c.review.notesForDoctor], ['Escalation Reason', c.review.escalationReason], ['Assigned Doctor', c.review.assignedDoctor], ['Alarm Decision', c.review.decision], ['Priority', c.priorityLabel], ['Severity', c.severity]])]; }
        if (tabName === 'Assessment') { T.kv = true; kvCards = [K('Patient / SAMPLE History', sampleKv), K('GPS Location', geoKv), K('Field Situation', fieldKv)]; }
        if (tabName === 'Vital Sign & EKG') { T.todoMon = true; todoTitle = 'Live Patient Monitor'; T.vit = true; }
        if (tabName === 'Telemedicine') { T.todoMon = true; todoTitle = 'Telemedicine — live bedside strip + sesi video'; T.msg = true; tabMsg = 'Sesi video belum dimulai. Telemedicine belum tersedia di versi ini.'; }
        if (tabName === 'Clinical Decision') {
          T.form = true; formTitle = 'Clinical Decision';
          const r = { ro: c.clinical.submitted };
          formFields = [F(c, 'clinical.clinicalNotes', 'Clinical Notes', 'ta', { ...r, col: 'span 2' }), F(c, 'clinical.remoteExam', 'Remote Examination Summary', 'ta', r), F(c, 'clinical.diagnosisUtama', 'Diagnosis Utama', 'in', r), F(c, 'clinical.diagnosisBanding', 'Diagnosis Banding', 'in', r), F(c, 'clinical.riskLevel', 'Risk Level', 'in', { ...r, ph: 'Low / Moderate / High' }), F(c, 'clinical.emergencyClassification', 'Emergency Classification', 'in', { ...r, ph: 'Immediate / Urgent / Delayed' }), F(c, 'clinical.medicationInstruction', 'Medication Instruction', 'ta', r), F(c, 'clinical.dose', 'Dose', 'in', r), F(c, 'clinical.adminMethod', 'Administration Method', 'in', r), F(c, 'clinical.drugSafety', 'Drug Safety Notes', 'in', r), F(c, 'clinical.executionInstruction', 'Execution Instruction', 'ta', r), F(c, 'clinical.monitoringInstruction', 'Monitoring Instruction', 'ta', r), F(c, 'clinical.stabilizationInstruction', 'Stabilization Instruction', 'ta', r), F(c, 'clinical.evacuationRecommendation', 'Evacuation Recommendation', 'ta', r), F(c, 'clinical.hospitalReferralRecommendation', 'Hospital Referral Recommendation', 'ta', r), F(c, 'clinical.priorityNotes', 'Priority Notes', 'in', r)];
          const off = c.clinical.submitted;
          formBtns = [B('Save Draft', () => this.act(id, {}, { wl: ['Clinical Decision', 'Draft clinical decision disimpan.'], extra: this.toast('Draft tersimpan.') }), 's', off),
            B('Recommend Evacuation', () => this.apply(id, x => setP(x, 'clinical.evacuationRecommendation', x.clinical.evacuationRecommendation || 'Direkomendasikan evakuasi segera.'), this.toast('Rekomendasi evakuasi ditambahkan.', 'info')), 's', off),
            B('Recommend Hospital Referral', () => this.apply(id, x => setP(x, 'clinical.hospitalReferralRecommendation', x.clinical.hospitalReferralRecommendation || 'Rujuk ke RS Pusat Pertamina.'), this.toast('Rekomendasi rujukan ditambahkan.', 'info')), 's', off),
            B('Submit to Alarm Center', () => { const evac = !!c.clinical.evacuationRecommendation; this.act(id, { status: 'In Progress', workflow: 'Evacuation Coordination', clinical: { ...c.clinical, submitted: true }, evacuation: { ...c.evacuation, status: evac ? 'Evakuasi Diminta' : c.evacuation.status } }, { tl: 'Clinical Decision dikirim oleh ' + uName, wl: ['Clinical Decision', 'Diagnosis: ' + (c.clinical.diagnosisUtama || '—')], audit: 'Submit Clinical Decision', extra: this.toast('Clinical Decision dikirim. Melanjutkan ke Alarm Center…', 'ok', { role: 'alarm', id, label: 'Buka sebagai Alarm Center' }) }); }, 'p', off)];
          formHint = off ? 'Clinical Decision sudah dikirim ke Alarm Center.' : '';
        }
        if (tabName === 'Medical Work Log') { T.table = true; T.addLog = true; tbl = { title: 'Medical Work Log', head: ['Timestamp', 'User', 'Role', 'Type', 'Notes'], rows: c.workLog.map(x => [x.time, x.user, x.role, x.type, x.notes]), empty: c.workLog.length === 0, emptyText: 'Belum ada work log.' }; }
      }
    }
    const wlTypes = ['Assessment Update', 'Alarm Center Review', 'Escalation', 'Clinical Decision', 'Evacuation Coordination', 'Hospital Handover', 'Closure'];
    const addWlFor = (cc, type) => () => { if (!s.wlDraft.trim() || !cc) return; this.act(cc.caseNumber, {}, { wl: [type, s.wlDraft.trim()], extra: { wlDraft: '' } }); };

    // ---------- KPIs ----------
    const sub = cases.filter(x => x.submitted);
    const execKpi = [['Kasus hari ini', sub.filter(x => x.created.startsWith('03 Des')).length], ['Kasus kritis', sub.filter(x => x.severity === 'Kritis' && x.status !== 'Closed').length], ['Evakuasi berjalan', sub.filter(x => x.status === 'In Progress').length], ['Telemedicine aktif', 0], ['Rata-rata response time', '8m'], ['Rata-rata review Alarm Center', '12m'], ['Rata-rata keputusan klinis', '22m'], ['Rata-rata waktu evakuasi', '48m']].map(([l, v]) => ({ l, v }));
    const execCharts = ['Cases by Facility', 'Cases by Classification', 'Cases by Severity', 'Cases by Priority', 'Evacuation by Type', 'Monthly Case Trend', 'Hospital Referral Statistics', 'SLA Compliance'];
    const rptKpi = [['Total Cases', sub.length], ['New Cases', sub.filter(SF.New).length], ['Pending Info', sub.filter(SF['Pending Information']).length], ['Escalated', sub.filter(SF.Escalated).length], ['Resolved', sub.filter(SF.Resolved).length], ['Closed', sub.filter(SF.Closed).length], ['Critical P1', sub.filter(x => x.priority === 'P1').length], ['SLA Breach', sub.filter(x => x.breach).length], ['Evacuations', sub.filter(x => x.evacuation.type).length], ['Avg Response', '8m'], ['Avg Review', '12m'], ['Avg Clinical', '22m'], ['Avg Evac', '48m'], ['Avg Handover', '1j 05m']].map(([l, v]) => ({ l, v }));
    const evacs = sub.filter(x => x.evacuation.type);
    const rptTables = [
      { title: 'Case Report', head: ['Case #', 'Patient', 'NIP', 'Location', 'Facility', 'Coordinates', 'Location Source', 'Classification', 'Priority', 'Severity', 'Status', 'Assigned Doctor', 'Alarm Decision', 'Hospital', 'Created'], rows: sub.map(x => [x.caseNumber, x.patient.name, x.patient.employeeId, x.geo.siteName, x.geo.facilityType, x.geo.lat + ', ' + x.geo.lng, x.geo.source, x.classification, x.priority, x.severity, x.statusLabel, x.doctorName, x.review.decision || '—', x.evacuation.hospital || '—', x.created]) },
      { title: 'Evacuation Report', head: ['Case #', 'Type', 'Asset', 'From', 'Hospital', 'ETA', 'Status', 'Handover'], rows: evacs.map(x => [x.caseNumber, x.evacuation.type, '—', x.evacuation.from || x.geo.siteName, x.evacuation.hospital || '—', x.evacuation.eta || '—', x.evacuation.status, x.evacuation.status === 'Serah Terima Selesai' ? 'Ya' : 'Belum']) },
      { title: 'SLA Report', head: ['Case #', 'Priority', 'Response', 'Review', 'Escalation', 'Decision', 'Evacuation', 'SLA Status'], rows: sub.map(x => [x.caseNumber, x.priority].concat(x.slaChips.slice(0, 5).map(k => k.label.split(': ')[1])).concat([x.breach ? 'Breached' : 'On track'])) },
      { title: 'Hospital Referral', head: ['Case #', 'Patient', 'Hospital', 'Contact', 'Referral Status', 'Handover Time'], rows: evacs.map(x => [x.caseNumber, x.patient.name, x.evacuation.hospital || '—', x.evacuation.hospitalContact || '—', x.evacuation.status, x.evacuation.status === 'Serah Terima Selesai' ? 'Selesai' : '—']) }
    ].map(t => ({ ...t, n: t.rows.length }));
    const TAG = (live) => live ? { tag: 'LIVE · TODO', tagBg: '#FDE68A', tagFg: '#713F12', border: 'dashed' } : { tag: 'STATIC', tagBg: '#E2EEEA', tagFg: '#0F172A', border: 'solid' };
    const admin = [['Monitor DB', ['TODO: koneksi db_monitor (device). Belum terhubung ke db_monitor.'], 1], ['Users (db_monitor)', ['Tidak tersedia.'], 1], ['Dokter Spesialis', DOCTORS, 0], ['Rumah Sakit Rujukan', HOSPITALS, 0], ['Clinics', ['Belum ada klinik.'], 1], ['Beds', ['Belum ada bed.'], 1], ['Vital parameter thresholds', ['Tidak ada data.'], 1], ['API keys', ['Tidak ada data.'], 1], ['Alarm codes', ['Tidak ada data.'], 1], ['User sessions', ['Tidak ada data.'], 1]].map(([t, items, live]) => ({ t, items, ...TAG(live) }));

    const tt = s.toastTo;
    return {
      nav, caseCount: cases.length, title: titles[s.screen], user: { ini: uName.split(' ').filter(x => /^[A-Z]/.test(x) && x !== 'Dr.').map(x => x[0]).join('').slice(0, 2), name: uName, role: uRole },
      toast: s.toast, toastBg: toastC[0], toastBd: toastC[1], toastFg: toastC[2], toastGo: tt ? goTo(tt.role, tt.id) : null, toastLabel: tt ? tt.label : '', dismiss: () => this.setState({ toast: null }),
      isRoles: s.screen === 'roles', isSite: s.screen === 'site', isConsole, isAlarm, isDoctor, isMonitor: s.screen === 'monitor', isReports: s.screen === 'reports', isAdmin: s.screen === 'admin',
      roleCards, reset: () => this.setState({ cases: SEED(), sel: { site: 'MED-2026-000001', alarm: null, doctor: null }, ...this.toast('Data demo direset.', 'info') }),
      sm, newCase, c: c || {}, hasC: !!sc, noC: s.screen === 'site' && !sc, steps: stepsFor(c),
      q, hasW: isConsole && !!c, noW: isConsole && !c, w, tabs, T, kvCards, formFields, formBtns, formTitle, formHint, tabMsg, tbl, report, todoTitle,
      goAlarm: go('alarm', 'alarm'), search: s.search, setSearch: (e) => this.setState({ search: e.target.value }), fStatus: s.fStatus, setFStatus: (e) => this.setState({ fStatus: e.target.value }), fSort: s.fSort, setFSort: (e) => this.setState({ fSort: e.target.value }),
      wlDraft: s.wlDraft, setWl: (e) => this.setState({ wlDraft: e.target.value }), wlType: s.wlType, setWlType: (e) => this.setState({ wlType: e.target.value }), wlTypes,
      addWl: addWlFor(c, s.wlType), addWlSite: addWlFor(sc, 'Assessment Update'),
      execKpi, execCharts, monKpi: ['Clinics', 'Beds', 'Patients', 'Live Vitals', 'Waveforms', 'Active Alarms', 'Unread Alerts', 'HL7 Logs'], rptKpi, rptTables, admin
    };
  }
}
