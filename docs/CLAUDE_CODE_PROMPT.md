# Prompt untuk Claude Code

Salin isi folder ini ke root repo `medevac/` (folder `docs/` digabung), lalu tempel prompt di bawah ke Claude Code.

---

Baca `CLAUDE.md`, `TECHNICAL.md`, `docs/REQUIREMENTS.md` (§0.1 dulu), dan `docs/design/HANDOFF_FRONTEND.md`.
Acuan perilaku UI adalah `docs/design/prototype/prototype-logic.js` dan web https://case-medic-flow.vercel.app.

Kerjakan `HANDOFF_FRONTEND.md` §8 secara berurutan, satu langkah per commit (Conventional Commits). Aturan:
- Ikuti tabel aksi §5 persis (status, workflow, timeline, work log, audit). Untuk konflik dengan `CLAUDE.md`, pakai default di §9; jangan mengarang aturan lain.
- Grafik device dibuat `DeviceTodo` saja.
- Setelah tiap langkah jalankan `make lint` dan `make test`; jangan lanjut sebelum hijau.
- Laporkan di akhir tiap langkah: file yang berubah, test yang ditambah, hal yang belum.

Mulai dari langkah 1.
