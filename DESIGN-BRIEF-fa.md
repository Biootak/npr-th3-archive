# بریف طراحی سایت آرشیو «بازگشت پدر خوانده»

سایت زنده: https://npr-th3-archive.pages.dev/
هاست: Cloudflare Pages (رایگان) — سقف ۲۰٬۰۰۰ فایل و ۲۵ مگابایت برای هر فایل.

## ساختار
- `site-src/index.html` — صفحه اصلی (فارسی، راست‌به‌چپ)
- `site-src/styles.css` — استایل‌ها
- `site-src/app.js` — منطق: جستجو، فیلتر نویسنده/سال، گالری، لایت‌باکس، صفحه‌بندی
- `build_site.py` — ساخت سایت از داده استخراج‌شده (پیام‌ها + عکس‌های WebP)
- `deploy_token.py` — انتشار روی Cloudflare Pages (توکن از stdin)
- `sample/` — نمونه واقعی داده: manifest.json و یک شارد پیام و ایندکس جستجو

## داده (تولیدشده توسط build_site.py در خروجی سایت)
- `manifest.json` — شمارش پیام/عکس/نویسنده، بازه تاریخ، فهرست شاردها، نویسنده‌ها و سال‌ها
- `data/shard-NNNN.json` — پیام‌ها، ۱۰۰۰تایی؛ هر رکورد: id, ids, date, author, username, text, photos[], media_kind, reply_to, views, link, group, topic_id
- `data/search-NNNN.json` — ایندکس جستجوی نرمال‌شده فارسی/عربی
- `photos/<message_id>.webp` — عکس فشرده WebP کیفیت ۷۵، حداکثر ۱۶۰۰px
- `llms.txt`, `robots.txt`, `sitemap.xml` — لایه دسترسی هوش مصنوعی؛ حذف نشوند.

## امکانات فعلی که باید حفظ شوند
جستجو در متن/نویسنده/یوزرنیم با نرمال‌سازی ی/ي و ک/ك، فیلتر نویسنده و سال،
فقط عکس‌دارها، مرتب‌سازی قدیمی/جدید، گالری موزاییکی، لایت‌باکس با کیبورد،
نمایش پیام پاسخ‌داده‌شده، تاریخ شمسی+میلادی، لینک مستقیم تلگرام هر پیام،
وضعیت قابل اشتراک در URL (هش).

## مقیاس نهایی
دو گروه تلگرام: حدود ۹۰٬۰۰۰ پیام و حدود ۱۷٬۰۰۰ عکس یکتا (بعد از حذف تکراری‌ها).
صفحه HTML جدا برای هر پیام ممکن نیست (سقف فایل)؛ داده شاردی JSON می‌ماند.
عکس‌ها lazy-load شوند؛ صفحه‌بندی پیام ۴۰ و گالری ۶۰ در هر صفحه.

## ساخت و انتشار
```bash
python3 build_site.py --input data/messages.jsonl --photos data/photos-webp --photo-ext webp --out site --base-url https://npr-th3-archive.pages.dev
echo "$CF_PAGES_TOKEN" | python3 deploy_token.py --site site
```
