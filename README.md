# AgentGuard — AI agent'lar için sesli onay kalkanı (Solana Testnet)

Banka şüpheli işlemde seni arar; AgentGuard'da telefonun konuşur. AI agent yalnızca **güvenli listedeki adreslere, limit altında** ödeme yapabilir. Diğer her işlem kontratta bekler ve sahibin onayı olmadan para çıkmaz.

Bu bir **testnet** projesidir. Kontrat Solana testnet'te: [`Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK`](https://explorer.solana.com/address/Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK?cluster=testnet). `NEXT_PUBLIC_AGENTGUARD_PROGRAM_ID` verilmezse web simülasyon modunda çalışır.

Testnet'te çalıştığını gösteren örnek işlemler:
- [Kasa açma](https://explorer.solana.com/tx/1fgdyFmcPqn4KfrVy8XMj9WrgKkDqnWxkZUwCZL4Lytb6D65QjdEMtDMUpWox1Kn542jUkvPTdiqQQyQaKm3CBh?cluster=testnet)
- [Limit altı, listedeki adrese anında ödeme](https://explorer.solana.com/tx/4wEYagDHxeWgY6FnV31undrxn4pKzczjjw3fLf8t63T9Rw5yFksoedSyDP7AissqxntJNKp8evcwtDwoK9KDe35D?cluster=testnet)
- [Yeni adres: para kasada bekletildi](https://explorer.solana.com/tx/4XR2eR1SqW6hjyWE6MCtmUiG3HEcrv8BRLX4Rkn86xaxViWKThfuF5NjmP8mnx5647WU11TWE8riQZcvVMSw1AHY?cluster=testnet)
- [Sahibin cüzdanıyla onayı](https://explorer.solana.com/tx/UdbMLTwG9WXhMKCK49s3VQEr4NSrwcisTvxTHN61sXKVeYGiSLAB9hPwxYuPSu4LLtuTo6AJyrfcCQaiJxrkidp?cluster=testnet)

## Kontrat (`programs/agentguard/src/lib.rs`, Anchor)

- `VaultConfig` PDA (`["vault", owner]`), ayrı `treasury` PDA (`["treasury", vault]`), `PendingTx` PDA (`["pending", vault, nonce]`)
- **Hızlı yol** `agent_execute_transfer`: kasa dondurulmamışsa, tekil ve günlük limit altındaysa ve **hedef adres listedeyse** anında öder. Aksi halde zincir reddeder (`AgentFrozen`, `ExceedsTxLimit`, `ExceedsDailyLimit`, `DestinationNotAllowed`). Yani agent anahtarı çalınsa bile saldırgan kendi adresine para çekemez.
- **Adres listesi**: en fazla 8 adres, `initialize_vault` ile başlar; sahip `add_allowed_destination` / `remove_allowed_destination` ile değiştirir.
- **Onaylı yol** `agent_request_transfer`: para çıkarmadan 5 dakikalık `PendingTx` açar. Sahip `approve_pending_tx` ile onaylar ya da `reject_pending_tx(also_freeze)` ile reddeder (isterse agent'ı aynı anda dondurur).
- Karar verilen `PendingTx` kapanır ve rent'i agent'a döner. Süresi dolanı herkes `expire_pending_tx` ile kapatabilir.
- Diğer: `set_frozen` (Kill-Switch), `update_policy`, `deposit`, `withdraw_owner`. Kasada rent altı kırıntı bırakan işlemler `TreasuryRentViolation` / `DepositBelowRentMinimum` ile reddedilir.

## Web (`apps/web`, Next.js 15)

- `/`: agent paneli ve Guardian ekranı yan yana. Dört senaryo var: normal ödeme, yeni adres, prompt injection, çalınmış agent anahtarı.
- `/agent`: yalnızca agent paneli.
- `/guardian`: telefona yüklenebilen Guardian ekranı (PWA). Sesli uyarı, onay/red, Kill-Switch, limitler ve güvenli adres listesi burada.

### Cüzdanla giriş (herkes kendi kasası)

- Her ziyaretçi Phantom/Solflare ile giriş yapar: sunucunun verdiği tek kullanımlık mesajı imzalar (işlem değildir, ücret ödenmez). Oturum HttpOnly çerezle 12 saat geçerlidir.
- Her cüzdanın kendi kasası, geçmişi ve adres listesi vardır; kimse başkasının kasasını göremez veya onaylayamaz.
- Sunucuda sahip anahtarı yoktur. Zincirdeki her sahip işlemini (kasa açma, onay/red, Kill-Switch, limit, adres listesi) kullanıcının cüzdanı imzalar; sunucu imzayı zincirde doğrular.
- Paylaşılan agent anahtarı işlem ücretlerini öder. Kasa açılırken cüzdandan agent'a 0,02 SOL yakıt gönderilir (agent'ın bakiyesi azsa).
- Gerçek bir agent bağlamak için `POST /api/agent/transfer` isteğini `x-agent-key: <AGENT_API_KEY>` başlığıyla ve gövdede `owner` (kasa sahibinin adresi) ile gönder. Agent bu yolla yalnızca transfer isteyebilir; kasa durumunu göremez, onay veremez. Anahtar `apps/web/.agentguard-secrets.json` içinde.

## Çalıştırma

```powershell
cd apps\web
npm.cmd install
npm.cmd run dev        # http://localhost:3000 , telefondan http://<PC-IP>:3000/guardian
```

Kontrat yüklenmeden (program ID yer tutucu) her şey simülasyonda çalışır; giriş yine cüzdanla yapılır.

İsteğe bağlı `apps/web/.env.local` ayarları için `apps/web/.env.example`'a bak. `ELEVENLABS_API_KEY` yoksa sesli uyarı tarayıcının Türkçe sesiyle çalışır.

## Yayın (Render, ücretsiz plan)

Uygulama oturumları, canlı akışı ve işlem geçmişini bellekte tutar. Bu yüzden tek ve sürekli çalışan bir Node sunucusu gerekir, serverless (Vercel) uygun değildir. `render.yaml` hazır:

1. Render'da **New → Blueprint** seç ve bu GitHub deposunu bağla.
2. Panelde `AGENT_SECRET_KEY` değerini gir: agent anahtarı, 64 sayılık JSON dizisi. Bu anahtar git'e girmez. Eksik olursa sunucu her yeniden başlatmada yeni bir agent üretir ve açılmış kasalar onu tanımaz.
3. Ücretsiz planda disk kalıcı değildir. Yeniden başlatmada oturumlar ve yerel işlem geçmişi silinir; kasa değerleri ve adres listesi zincirden geri okunur.

## Kontrat derleme, test ve deploy (WSL Ubuntu)

```bash
bash scripts/setup-wsl-solana.sh     # bir kez: Rust, Solana CLI, Anchor 0.31.1
bash scripts/build-and-test.sh       # derle + yerel validator'da test, .so/IDL'i Windows'a kopyala
bash scripts/deploy-testnet.sh       # yalnızca testnet'e yükler (önce build-and-test)
```

> **SBPFv3 notu:** testnet'te SIMD-0500 etkin, yani yeni SBPF v0/v1/v2 programları yüklenemiyor. Program Agave 4.x araçlarıyla (`cargo build-sbf --arch v3`) derlenir. Anchor'ın genesis'ten yüklemesi v3'ü çalıştıramadığı için testler programı yerel validator'a gerçek yükleyiciyle kurup `anchor test --skip-deploy --skip-local-validator` ile koşar. Script'ler bunu yapıyor.
>
> **Bilinen bağımlılık uyarıları:** `npm audit` uyarıları Next'in içindeki `postcss` (yalnızca kendi CSS'imizi derliyor) ve `@solana/web3.js` içindeki `jayson`/`stream-json`/`uuid` (yalnızca seçtiğimiz RPC'nin yanıtlarını işliyor) kaynaklı. Düzeltmeleri büyük sürüm yükseltmesi gerektiriyor; hackathon sonrasına bırakıldı.
>
> Derleme notu: Solana platform-tools cargo 1.84 kullanır. `programs/agentguard/Cargo.toml` içinde `rust-version = "1.84"` tanımlı; `blake3 1.8.2` ve `ahash 0.8.11` sürümleri `Cargo.lock`'ta sabit. Kilit dosyasını körlemesine `cargo update` ile yenileme.
