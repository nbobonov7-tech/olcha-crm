# Olcha CRM

"Bulutli texnologiyalar" fani kurs loyihasi: mijozlar bilan ishlash uchun CRM tizimi (Node.js, HTML/CSS/JS).

## Imkoniyatlar
- Mijozlar, eslatmalar, sotuvlar, mahsulotlar, to'lovlar bilan ishlash
- Mijoz hujjatlarini Amazon S3 ga yuklash
- Ma'lumotlar Amazon RDS (PostgreSQL) da saqlanadi

## AWS arxitekturasi (region eu-north-1)
- Amazon EC2 (Ubuntu, t3.micro): nginx + Node.js ilova
- Amazon RDS PostgreSQL: faqat EC2 dan kirish mumkin
- Amazon S3: yopiq bucket, IAM role orqali minimal ruxsat
- Amazon CloudWatch + SNS: CPU 70% dan oshsa email ogohlantirish
- Security Group: faqat SSH (mening IP) va HTTP 80 ochiq

## Ishga tushirish
1. `npm install`
2. `.env.example` faylidan `.env` nusxa olib, o'z qiymatlaringizni kiriting
3. `node server.js` (ilova 3000-portda ishlaydi)

Maxfiy sozlamalar (`.env`) repozitoriyga qo'shilmagan.

Muallif: Gaybullayev Shohjahon
