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

Cron berjalan tiap 15 menit sebagai pemeriksa jadwal, tetapi hanya memanggil endpoint tanggal pada slot yang lolos aturan WIB. Respons tanggal membawa status pertandingan, termasuk live, sehingga endpoint live terpisah tidak diperlukan. Normalnya sekitar 22 request/hari; jika halaman pertama menyatakan ada halaman berikutnya, Worker mengambil halaman kedua saja. Batas terburuk terjadwal 44 request/hari (22 siklus × 2 halaman), masih di bawah 50. Periode 04:00–05:59 dilewati. Jika refresh gagal/429, nilai KV lama tidak disentuh.

Periksa nama field respons RapidAPI jika API mengubah bentuk payload; mapper sekarang menerima array langsung atau properti `matches`, `data`, `results`, dan `response`.
