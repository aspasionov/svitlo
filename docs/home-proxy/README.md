# Домашній проксі: Tailscale + tinyproxy

poe.pl.ua не відповідає закордонним IP. Тому сервер ходить на сайт через домашній пристрій з українським IP:

```
[Сервер] ──Tailscale──> [Дім: tinyproxy :8888] ──> poe.pl.ua
POE_PROXY=http://<tailscale-IP-дому>:8888
```

- Tailscale: приватна зашифрована мережа між твоїми пристроями. Порти на роутері відкривати не треба. Безкоштовно до 100 пристроїв.
- tinyproxy: маленький HTTP-проксі. Конфіг тут пускає **тільки сервер** і **тільки на poe.pl.ua**.

Домашній пристрій має бути увімкнений і жити від батареї разом із роутером: Raspberry Pi, міні-ПК або Mac.

---

## 1. Акаунт Tailscale

Зареєструйся на https://login.tailscale.com (через Google/GitHub). Обидва пристрої мають бути в одному акаунті.

## 2. Сервер (Linux)

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up            # відкрий посилання й увійди
tailscale ip -4              # запиши: це IP СЕРВЕРА, напр. 100.101.102.103
```

## 3. Домашній пристрій

### Варіант A: Raspberry Pi / Linux

```bash
# Tailscale
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
tailscale ip -4              # запиши: це IP ДОМУ, напр. 100.90.80.70

# tinyproxy
sudo apt install -y tinyproxy
sudo curl -fsSL -o /etc/tinyproxy/tinyproxy.conf https://raw.githubusercontent.com/aspasionov/svitlo/main/docs/home-proxy/tinyproxy.conf
sudo curl -fsSL -o /etc/tinyproxy/filter        https://raw.githubusercontent.com/aspasionov/svitlo/main/docs/home-proxy/filter
sudo nano /etc/tinyproxy/tinyproxy.conf          # Allow 100.64.0.1 → IP СЕРВЕРА з кроку 2
sudo systemctl enable --now tinyproxy
sudo systemctl restart tinyproxy
```

### Варіант B: Mac

1. Встанови Tailscale з App Store, увійди і в налаштуваннях постав **Launch at login**. IP дому видно в меню Tailscale.
2. Встанови tinyproxy:
   ```bash
   brew install tinyproxy
   cd /path/to/svitlo-watch/docs/home-proxy
   cp filter /opt/homebrew/etc/tinyproxy/filter
   cp tinyproxy.conf /opt/homebrew/etc/tinyproxy/tinyproxy.conf
   nano /opt/homebrew/etc/tinyproxy/tinyproxy.conf
   ```
   У конфігу:
   - видали рядки `User` і `Group`;
   - заміни `Allow 100.64.0.1` на IP **сервера**;
   - `Filter` направ на `/opt/homebrew/etc/tinyproxy/filter`.
3. Запусти: `brew services start tinyproxy`
4. Mac не має засинати: System Settings → Battery → Options → *Prevent automatic sleeping…*

## 4. Перевірка з сервера

```bash
# має вивести 200
curl -s -o /dev/null -w "%{http_code}\n" -m 20 \
  -x http://<IP-ДОМУ>:8888 -X POST https://www.poe.pl.ua/customs/newgpv-info.php

# має НЕ пройти (000 або 403): проксі пускає тільки poe.pl.ua
curl -s -o /dev/null -w "%{http_code}\n" -m 10 -x http://<IP-ДОМУ>:8888 https://www.google.com
```

## 5. Підключити до svitlo-watch

У `.env` на сервері:
```
POE_PROXY=http://<IP-ДОМУ>:8888
```
```bash
docker compose up -d
docker compose run --rm svitlo node scripts/schedule.js   # має показати графік
```

### Якщо з хоста `curl` працює, а з Docker ні
Значить, контейнер не бачить мережу Tailscale. Переведи сервіс у мережу хоста (`docker-compose.yml`):
```yaml
    network_mode: host
    environment:
      HOST: 127.0.0.1      # ВАЖЛИВО: інакше порт 8787 буде відкритий у інтернет
```
і прибери блок `ports:`.

---

## Безпека
- Проксі доступний тільки всередині Tailscale, з інтернету його не видно.
- `Allow` пускає лише IP сервера, `Filter` лише poe.pl.ua, `ConnectPort 443` лише HTTPS. Навіть якщо хтось потрапить у твою Tailscale-мережу, він не зможе ходити через твій домашній IP куди завгодно.
- Додатково можна обмежити доступ в ACL Tailscale (admin console → Access controls), дозволивши серверу тільки `<дім>:8888`.

## Якщо вдома зникне інтернет
Графік не оновиться, але svitlo-watch покаже **останній збережений** із поміткою. Коли зв'язок повернеться, графік оновиться сам, протягом `SCHEDULE_POLL_MIN` хвилин.
