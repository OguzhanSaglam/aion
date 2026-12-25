# AION kurulumu

Ayrıntılı ve tam belge: [INSTALL.md](INSTALL.md). Bu sayfa en kısa yolu anlatır.

## Gerekenler

- 2 çekirdek ve 4 GB belleği olan bir Linux sunucu
- Docker ve Docker Compose
- Sunucuya yönlenen bir alan adı, açık 80 ve 443 portları

## Kurulum

```sh
cd deploy/docker-compose
./install.sh aion.sirketiniz.com
```

1. Betik bittiğinde ekrana bir kurulum anahtarı (setup token) yazar.
2. Tarayıcıda alan adınızı açın, anahtarı girin, kuruluşunuzu ve hesabınızı oluşturun.
3. **Get started** sayfası sizi ilk ajan kaydına götürür: token oluşturun, kodu kopyalayın, ajanınızı çalıştırın.

`.env` dosyasının bir kopyasını sunucu dışında saklayın. İçindeki `AION_SECRET_KEY` kaybolursa kayıtlı bağlantı parolaları okunamaz.

## Sonraki adımlar

- **Kubernetes ve Prometheus:** Settings, Connections. Küme için salt okunur hesap: `deploy/kubernetes/reader.yaml`.
- **Bildirim:** Settings, Notifications. Slack veya webhook.
- **Ekip:** Settings, Members. AION e-posta göndermez; davet bağlantısını siz iletirsiniz.
- **Alarm kuralları:** Settings, Alert rules. Hazır kuralların yanına kendi kuralınızı ekleyebilirsiniz.
- **Parolasını unutan üye:** Settings, Members, Reset password. Çıkan bağlantıyı üyeye siz iletirsiniz.
- **Koyu tema:** Sağ üstteki hesap menüsü, Appearance.
- **Yedek:** `./backup.sh`. Her gün çalışması için cron'a ekleyin:
  `15 3 * * * /opt/aion/deploy/docker-compose/backup.sh`

## Kendi bilgisayarında denemek

`./install.sh localhost`. Tarayıcı sertifika uyarısı verir, bu beklenen bir durumdur.
