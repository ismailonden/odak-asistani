# Odak Asistanı

ADHD dostu planlama ve hatırlatma botu. Yapılacakları serbest metinle alır, parçalar, takvimdeki boşluklara yerleştirir
ve zamanı gelince Telegram'dan yazar. iPhone bu mesajı Huawei Sağlık üzerinden Watch Fit 2'ye titreşimle iletir.

## Mimari

```
Supabase pg_cron (10 sn) ──► Vercel /api/tick ──► claim_due_reminders()
                                   │  her hatırlatmayı tam saniyesine kadar bekler
                                   ▼
                     Telegram ──► iPhone ──► Huawei Sağlık ──► Watch Fit 2

Kullanıcı mesajı ──► /api/telegram ──► ayrıştırıcı (lib/parse.ts, ücretsiz)
                                   └─► planlayıcı ──► Google Takvim (isteğe bağlı)
                                   └─► reminders tablosu
```

- Gönderim sapması ~1 sn: tick önümüzdeki 12 sn'yi alır, her hatırlatmayı tam zamanına kadar bekletir.
- Çift gönderim `FOR UPDATE SKIP LOCKED` ile engellenir; hata olursa 5 sn sonra 3 kez yeniden denenir.
- Gizli anahtarlar (`tick_secret`, `webhook_secret`) veritabanında üretilir (`app_config`), elle kopyalanmaz.
- Görev ayrıştırma kural tabanlı ve ücretsizdir. `ANTHROPIC_API_KEY` eklenirse Claude devreye girer (ücretli).

## Bildirim zinciri

| Zaman | Saatte görünen |
|---|---|
| 10 dk önce | ⏳ 10 dk sonra: … |
| Başlangıç | ▶️ ŞİMDİ: … + ilk adım (Başladım / 10 dk / Parçala) |
| +5 ve +15 dk | 👋 / 🧩 dürtme (başlanmadıysa) |
| Her 25 dk | 🔎 odak yoklaması (başlandıysa) |
| Bitiş | ⏹️ Bitti mi? (Bitti / +15 dk / Sonra) |
| 08:30 / 21:00 | ☀️ sabah planı / 🌙 akşam özeti |

## Kurulum

1. Vercel'de proje + Vercel Marketplace'ten Supabase (ücretsiz) bağlayın; `SUPABASE_URL` ve
   `SUPABASE_SERVICE_ROLE_KEY` otomatik gelir.
2. Supabase SQL Editor'de `supabase/schema.sql`, ardından adresi düzenleyip `supabase/cron.sql` çalıştırın.
3. Yayınladıktan sonra `https://ADRESINIZ/kurulum` sayfasını açın, @BotFather'dan aldığınız token'ı yapıştırın.
   Webhook kendiliğinden kurulur.
4. Telegram'da bota `/start` yazın. Huawei Sağlık > Bildirimler'de Telegram açık olsun.

İsteğe bağlı ortam değişkenleri: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Google Takvim),
`ALLOWED_CHAT_IDS` (sadece belirli sohbetler), `ANTHROPIC_API_KEY` (yapay zeka ayrıştırma).

Durum kontrolü: `https://ADRESINIZ/api/setup`
