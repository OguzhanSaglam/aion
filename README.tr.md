# AION

[English](README.md) | **Türkçe**

AION, yapay zekâ ajanlarınızın ne yaptığını ve bunu yaparken hangi makinelere, modellere ve servislere bağlı olduğunu gösterir. Kendi sunucunuzda çalışır ve tek bir soruyu yanıtlar:

**Bu ajan yavaş, takılmış, hata veriyor veya pahalı. Ne yapıyor, nerede çalışıyor ve neye bağlı?**

![Genel bakış: üstte ajanlar, çağırdıkları servisler ve ikisini taşıyan makineler](docs/images/overview.png)

Görseldeki veriler simülasyondandır. Yeni kurulum boş başlar. Konsolun dili İngilizcedir.

## Kurulum

Docker kurulu, 2 çekirdekli ve 4 GB bellekli bir Linux sunucu ile bu sunucuya yönlenen bir alan adı gerekir.

```sh
cd deploy/docker-compose
./install.sh aion.sirketiniz.com
```

Betik gizli anahtarları üretir, AION'u TLS ile başlatır ve kurulum anahtarını bir kez gösterir. Adresi açın, anahtarı girin, kuruluşunuzu oluşturun. **Get started** sayfası sizi ilk ajan kaydına götürür.

Adım adım anlatım: [docs/KURULUM.md](docs/KURULUM.md). Kubernetes, tek oturum açma, yedekleme ve güncelleme (İngilizce): [docs/INSTALL.md](docs/INSTALL.md), [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Neler var

| | |
|---|---|
| Ajan çalıştırmaları | Her model çağrısı, araç çağrısı, devir ve yeniden deneme tek zaman çizgisinde; token sayısı, tahmini maliyet ve sürenin nereye gittiği |
| Topoloji | Ajanlar, servisler, pod'lar, düğümler ve GPU'lar tek çizimde. Her çizgi, bağlantının bildirilmiş mi, çıkarılmış mı, yoksa yalnızca aday mı olduğunu gösterir |
| Olaylar | Hazır alarm kuralları ve kendi kurallarınız. İlişkili alarmlar tek olayda toplanır; Slack ve webhook bildirimi gider |
| İnceleme | Sabit kurallarla sıralanmış hipotezler. Her iddia kanıtına bağlanır, bilinmeyenler ayrıca listelenir |
| Model sunucuları ve GPU'lar | Kuyruk, KV önbelleği, ilk token süresi, kullanım, bellek, sıcaklık ve güç; kendi Prometheus'unuzdan |
| Yönetişim | Tanımlı eylem istekleri, politikalar, onaylar ve yalnızca eklenebilen, hash zincirli denetim kaydı |
| Erişim | Parola veya OpenID Connect, proje kapsamlı altı rol, PostgreSQL'in zorunlu kıldığı kiracı yalıtımı |

## Bilmeniz gerekenler

- **AION yalnızca okur.** Onaylar kaydedilir. Sistemlerinizi değiştiren bir kod yoktur.
- **İstemler ve yanıtlar saklanmaz.** Geldikleri anda silinir. Süreler, token sayıları, adlar ve hatalar tutulur.
- **Verileriniz yerinde kalır.** Metrikler sizin Prometheus'unuzda durur. AION çalıştırma bilgilerini, bağımlılık grafiğini, olayları ve denetim kaydını tek bir PostgreSQL veritabanında tutar.

## Durum

Alfa, 0.1.0. Bağımsız bir güvenlik incelemesinden geçmedi; hassas verilerle kullanmadan önce yaptırın. Gerçek bir Kubernetes 1.38 API'si, Prometheus 2.45 ve PostgreSQL 16 ile çalıştırıldı, fiziksel GPU ile henüz denenmedi. Denenen ve denenmeyenlerin listesi (İngilizce): [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Geliştirme

Node.js 22.22 veya üstü yeterli. Veritabanı ya da Docker gerekmez.

```sh
npm ci
npm run build
npm run simulate   # http://localhost:8080, simüle edilmiş küme ve üç saatlik geçmiş
npm run lint && npm run typecheck && npm test
```

## Lisans

[Apache License 2.0](LICENSE).
