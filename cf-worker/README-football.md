# Football RapidAPI Worker

Fitur jadwal utama berada di `football-api.js` dan terhubung dari `worker.js`. `GET /api/matches` hanya membaca KV. RapidAPI dipanggil oleh Cron atau `POST /api/refresh` admin.

## Setup Cloudflare

1. Buat KV namespace: `npx wrangler kv namespace create FOOTBALL_CACHE`.
2. Ganti `REPLACE_WITH_KV_NAMESPACE_ID` di `wrangler.toml` dengan ID yang diberikan. Buat preview namespace juga jika memakai `wrangler dev`.
3. Dari direktori `cf-worker`, daftarkan secret tanpa menaruhnya di kode:

   ```sh
   npx wrangler secret put RAPIDAPI_KEY
   npx wrangler secret put ADMIN_REFRESH_TOKEN
   ```

   `RAPIDAPI_KEYS` dapat dipakai sebagai secret opsional berisi daftar key dipisah koma; kalau tidak ada, Worker memakai `RAPIDAPI_KEY`.
4. Sesuaikan route `tv.ykn.my.id/api/*` di `wrangler.toml` dengan domain Pages yang dipakai, lalu deploy Worker: `npx wrangler deploy`.
5. Frontend memakai `/api` pada domain yang sama secara default. Untuk host berbeda, atur `VITE_FOOTBALL_API_URL` ke URL dasar Worker (tanpa trailing slash), lalu build Pages lagi.

Header refresh manual: `X-Admin-Token: <ADMIN_REFRESH_TOKEN>` pada `POST /api/refresh`.

Cron berjalan tiap 15 menit sebagai pemeriksa jadwal, tetapi hanya memanggil `GET /all-match` pada slot yang lolos aturan WIB. Endpoint ini mengembalikan pertandingan live dan upcoming dalam satu respons, jadi normalnya 22 request/hari. Maksimal ada 25 request unik untuk link siaran (hasilnya di-cache 5 menit) dan 3 refresh admin, sehingga anggaran rencana total 50 request/hari. Periode 04:00–05:59 dilewati. Jika refresh jadwal gagal/429, nilai KV lama tidak disentuh.

Host yang dipakai adalah `football-live-stream-api.p.rapidapi.com`. Mapper membaca objek `result` dan field seperti `home_name`, `away_name`, `home_flag`, `away_flag`, `kickoff`, `status`, dan `score`. Periksa dokumentasi provider jika format respons berubah.
