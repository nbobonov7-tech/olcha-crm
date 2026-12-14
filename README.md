# Olcha CRM

"Bulutli texnologiyalar" fani kurs loyihasi: savdo bo'limi uchun CRM tizimi.
Mijozlar, eslatmalar, buyurtmalar, to'lovlar, mahsulotlar va hisobotlar bilan ishlaydi.
Ilova to'liq AWS bulutida joylashgan.

**Manzil:** https://zavqi.uz

## Imkoniyatlar

- Bosh sahifa (dashboard): davr tanlash, KPI kartalar (o'tgan davr bilan solishtirish), sotuv dinamikasi grafigi
- Sotuv voronkasi (kanban): mijozni sichqoncha bilan bosqichdan bosqichga sudrab o'tkazish, biznes qoidalar tekshiriladi
- Mijozlar bazasi: qidiruv, filtr, saralash, CSV import/eksport, har bir mijoz tarixi
- Mijozlarni operatorlarga avtomatik teng taqsimlash
- Eslatmalar (qayta qo'ng'iroq va boshqalar), muddati o'tganlari alohida ko'rinadi
- Buyurtmalar → to'lovlar → qarzdorlik: summa va "Sotib oldi" holati buyurtmalardan avtomatik hisoblanadi
- Mijoz hujjatlarini Amazon S3 ga yuklash
- Hisobot: 6 ta KPI (o'tgan davr bilan), sotuv dinamikasi, manbalar bo'yicha sotuv, holatlar, oylik konversiya, operatorlar natijasi
- Buyurtmalar kanbani (sudrab holatni o'zgartirish) va jadval ko'rinishi
- To'lovlar: jami savdo / to'langan / qarz, hisob-kitoblar jadvali (qidiruv, to'lov holati filtri), to'lovlar dinamikasi va pul holati diagrammasi
- Yorug' va qorong'i rejim, telefon va kompyuterga moslashgan dizayn

## Arxitektura

```mermaid
flowchart LR
    U[Foydalanuvchi brauzeri] -- HTTPS --> N
    subgraph EC2 [Amazon EC2 · Ubuntu · t3.micro]
        N[nginx<br/>TLS: Let's Encrypt] --> A[Node.js / Express<br/>127.0.0.1:3000]
    end
    A -- SSL, 5432 --> R[(Amazon RDS<br/>PostgreSQL)]
    A -- IAM role --> S[(Amazon S3<br/>hujjatlar)]
    C[CloudWatch] -- alarm --> SNS[SNS → email]
    C -. kuzatadi .-> EC2
```

| AWS xizmati | Vazifasi | Xavfsizlik va sozlamalar |
|---|---|---|
| **EC2** (t3.micro, eu-north-1) | nginx + Node.js ilova | Security Group: 80/443 hammaga, 22 faqat administrator IP sidan. IMDSv2 majburiy. Disk (EBS) KMS bilan shifrlangan, yangi disklar ham avtomatik shifrlanadi. Ilova faqat `127.0.0.1` da tinglaydi |
| **RDS PostgreSQL** (db.t4g.micro) | Barcha ma'lumotlar | Internetdan yopiq (faqat EC2 security group'idan), shifrlangan, SSL ulanish, kunlik avtomatik zaxira (Free Tier chegarasi: 1 kun) + muhim o'zgarishlardan oldin qo'lda snapshot, o'chirishdan himoya |
| **S3** (`olcha-crm-files-2026`) | Mijoz hujjatlari | Ommaviy kirish to'liq bloklangan, AES-256 shifrlash, versiyalash (o'chirilgan hujjat 30 kun ichida tiklanadi). Kalit ishlatilmaydi: EC2 **IAM role** faqat shu bucket'ga Get/Put/Delete/List huquqiga ega |
| **IAM** | `olcha-crm-ec2-role`, administrator foydalanuvchi | Server roli — eng kam huquq tamoyili (least privilege). Konsolda root emas, `olcha-admins` guruhidagi IAM foydalanuvchi ishlatiladi; kuchli parol siyosati |
| **CloudWatch + SNS** | Monitoring | CPU > 70% ogohlantirishi; EC2 tizim tekshiruvi xato bersa, avtomatik tiklash + email |
| **AWS Budgets** | Xarajat nazorati | Oyiga 10 USD: 80% sarflansa yoki prognoz oshsa email |
| **CloudFront** | `crm.zavqi.uz` eski manzili | HTTPS (ACM sertifikati), yagona manba — EC2; asosiy manzilga yo'naltiradi |

Domen `zavqi.uz` (DNS: eskiz.uz) to'g'ridan-to'g'ri EC2 ga ulangan. Barcha boshqa manzillar
(`http://`, `www`, IP, `crm.zavqi.uz`) `https://zavqi.uz` ga yo'naltiriladi.

## Rollar va ruxsatlar

Ruxsatlar ikki joyda tekshiriladi: interfeysda (tugma ko'rinmaydi) va **serverda** (so'rov rad etiladi).
Brauzer kodini o'zgartirib, ruxsatni chetlab o'tib bo'lmaydi.

| Amal | Admin | Operator |
|---|:---:|:---:|
| Barcha mijozlarni ko'rish | ✓ | — |
| O'z mijozlarini ko'rish va tahrirlash | ✓ | ✓ |
| Mijoz qo'shish | ✓ | ✓ |
| Mijozni operatorga biriktirish | ✓ | — |
| Mijozni o'chirish | ✓ | — |
| Eslatma qo'yish | ✓ | ✓ |
| Buyurtma kiritish va holatini o'zgartirish | — | ✓ |
| To'lov kiritish | — | ✓ |
| Buyurtma va to'lovni o'chirish | ✓ | — |
| Mahsulot katalogini boshqarish | ✓ | — |
| Hujjat yuklash (S3) | ✓ | ✓ |
| Hujjatni o'chirish | ✓ | — |
| To'liq hisobot va operatorlar natijasi | ✓ | — |
| O'z hisoboti | ✓ | ✓ |
| Xodim qo'shish, parolini tiklash | ✓ | — |
| Zaxira nusxa olish va tiklash | ✓ | — |
| O'z parolini o'zgartirish | ✓ | ✓ |

**Nega admin sotmaydi?** Admin savdo bo'limini nazorat qiladi: mijozlarni taqsimlaydi, katalog va xodimlarni
boshqaradi, hisobotni ko'radi. Sotuvni (buyurtma, to'lov) mijozga biriktirilgan operator qiladi.
Bu vazifalar ajratilishi (segregation of duties) tamoyili: sotuvni kirituvchi va uni o'chira oluvchi boshqa-boshqa odam.

## Biznes qoidalari

- "Sotib oldi" holati qo'lda qo'yilmaydi: buyurtma **Yetkazildi** bo'lganda avtomatik qo'yiladi.
  Buyurtma bekor bo'lsa, mijoz "Qiziqdi" holatiga qaytadi.
- Mijozning sotuv summasi = yetkazilgan buyurtmalar yig'indisi.
- Qarz = yetkazilgan buyurtma summasi − to'langan summa. Qoldiqdan ortiq to'lov kiritib bo'lmaydi.
- Buyurtma narxi kiritilgan paytda qotiriladi (keyin mahsulot narxi o'zgarsa ham, eski buyurtma o'zgarmaydi).
- Buyurtmalarda ishlatilgan mahsulotni o'chirib bo'lmaydi; mijoz o'chirilsa, uning buyurtma va to'lovlari ham o'chadi.

## Xavfsizlik

- Parollar **scrypt** bilan xeshlanadi, ochiq holda hech qayerda saqlanmaydi va brauzerga yuborilmaydi
- Sessiya: tasodifiy token, `HttpOnly; Secure; SameSite=Strict` cookie, 12 soat
- Login urinishlari cheklangan: 15 daqiqada 10 ta xato → vaqtincha blok
- Operator serverdan faqat o'z mijozlari, buyurtmalari va to'lovlarini oladi
- Har bir yozish so'rovida yozuvlar bittalab tekshiriladi; ruxsatsizlari saqlanmaydi va logga yoziladi
- HTTPS (TLS 1.2/1.3), HSTS, Content-Security-Policy, X-Frame-Options, nosniff
- Maxfiy sozlamalar (`.env`, `*.pem`) repozitoriyga qo'shilmaydi

## Loyiha tuzilmasi

```
server.js               API, autentifikatsiya, rol qoidalari, S3
public/                 Brauzer ilovasi (HTML, CSS, JS — freymvorksiz)
test/rules.test.js      Rol ruxsatlari testlari
scripts/set-password.js Parolni serverda tiklash
deploy/                 nginx va systemd sozlamalari
```

## Ishga tushirish

Talab: Node.js 20.6+ va PostgreSQL.

```bash
npm install
cp .env.example .env      # qiymatlarni to'ldiring
npm test                  # rol ruxsatlari testlari
npm start                 # http://127.0.0.1:3000
```

Baza bo'sh bo'lsa, birinchi ishga tushishda `admin` foydalanuvchisi yaratiladi
(parol `ADMIN_INITIAL_PASSWORD` dan yoki logga chiqadi — kirgach almashtiring).
Parolni unutganda: `npm run set-password -- admin`.

## Serverga joylash (EC2)

```bash
sudo cp deploy/olcha-crm.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo cp deploy/nginx.conf /etc/nginx/sites-available/olcha-crm && sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/certbot -d zavqi.uz -d www.zavqi.uz
sudo systemctl restart olcha-crm
```

## Ma'lum cheklovlar va keyingi qadamlar

- Ma'lumotlar RDS da JSONB ko'rinishida saqlanadi (bitta jadval). Keyingi bosqich — har bir obyekt
  uchun alohida jadval (customers, orders, payments) va REST API.
- Sessiyalar server xotirasida: server qayta ishga tushsa, foydalanuvchilar qayta kiradi.

Muallif: Gaybullayev Shohjahon
