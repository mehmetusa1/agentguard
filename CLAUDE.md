# AgentGuard — Claude için proje notları

Kullanıcıyla **Türkçe** konuş. Kod, yorumlar ve iç düşünme İngilizce olabilir.

## Ne bu proje
Solana **testnet** projesi. Anchor kontratı (`programs/agentguard/src/lib.rs`, PolicyVault) ve Next.js 15 web (`apps/web`). AI agent limit altında ve **zincirdeki adres listesindeki** adreslere anında ödeme yapabilir. Diğer her işlem `PendingTx` olarak bekler; Guardian ekranı sesli uyarı verir, sahip onaylar, reddeder ya da dondurur. Dev3pack Global Hackathon (27–29 Kasım 2026) için yapıldı; hedef track'ler Best App on Solana, Solana Mobile ve SuperteamTR.

## Kurallar
- Kontratı güncellemeden (upgrade), bir şeyi yayımlamadan (GitHub, Vercel, paylaşım, Drive) önce **kullanıcıya sor**. Drive yedeğini güncelleme (kullanıcı istemedi).
- Proje git deposu değil.

## Durum (2026-11-28)
- **Kontrat TESTNET'TE** (kullanıcı onayıyla): `Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK`, yükleme slotu 470126614. Güncelleme yetkisi WSL'deki `~/.config/solana/id.json` (`9RJa1dN1kUJ7xjiR6vXopAy4uG1b5yfK2D4zjJxYqGdx`, yaklaşık 9,2 testnet SOL). `apps/web/.env.local` testnet'e bağlı. Testnet'te uçtan uca 7/7 geçti (README'de Explorer linkleri var).
- **Testnet tuzağı (SIMD-0500)**: testnet yeni v0/v1/v2 program yüklemesini kabul etmiyor ("sbpf_version … not enabled"); yalnızca **SBPFv3** kabul ediyor. CLI 2.3 ve platform-tools v1.48'in v3'ü eski taslak biçimde ("invalid file header"). Çözüm: `~/.local/share/solana/install/releases/stable-d0fa…/solana-release/bin` içindeki **Agave 4.4.1** (cargo-build-sbf 4.5, Rust 1.95). Script'ler bu yolu PATH'in başına koyuyor. Anchor'ın genesis'ten yüklemesi v3'ü çalıştıramıyor ("Program is not deployed"), bu yüzden `build-and-test.sh` programı yerel validator'a gerçek yükleyiciyle kurup `anchor test --skip-build --skip-deploy --skip-local-validator` çalıştırıyor. Aktif `solana` sürümü (2.3.0) değiştirilmedi.
- İstek sınırları (`src/lib/rate-limit.ts`): transfer dakikada 20/kasa, kasa başına en fazla 5 açık PendingTx, giriş kodu dakikada 10/adres (toplam 300), TTS dakikada 15, Solana işlemleri dakikada 20; oturum sayısı en fazla 5000.
- **PIN kaldırıldı, cüzdanla giriş (seçenek B)**:
  - Giriş `src/lib/wallet-auth.ts` ile yapılıyor (tek kullanımlık mesaj + ed25519 doğrulama, oturum çerezi). Rotalar: `/api/auth/challenge` ve `/api/auth/session`.
  - Store her cüzdan için ayrı kasa tutuyor. `.agentguard-state.json` biçimi `{version:2, owners}`; en fazla 500 sahip, sahip başına 50 işlem geçmişi.
  - Sunucuda **sahip anahtarı yok**. Zincirdeki sahip işlemleri her zaman `externalSignature` ister; imza `verifyOwnerSignedInstruction` ile doğrulanır. Simülasyonda imza gerekmez.
  - Paylaşılan agent anahtarı `getAgentKeypair()`'den geliyor (`.agentguard-demo-keys.json` içindeki `agent`). Kasa açılırken cüzdandan agent'a 0,02 SOL yakıt gider.
  - Agent API isteği `x-agent-key` başlığı ve gövdede `owner` ister; yalnızca daha önce giriş yapmış sahipler için çalışır. Agent API anahtarı `.agentguard-secrets.json` içinde.
- **Zincirde adres listesi**: `VaultConfig.allowed_destinations` (en fazla 8, struct'ın sonunda; eski alanların byte offset'leri değişmedi, liste 115. bayttan başlıyor). `initialize_vault(tx, daily, allowed)` imzası değişti. Yeni talimatlar `add_allowed_destination` / `remove_allowed_destination`. `agent_execute_transfer` listede olmayan adrese `DestinationNotAllowed` verir. Yeni hatalar enum'un sonuna eklendi: `DestinationNotAllowed`, `DestinationAlreadyAllowed`, `AllowListFull`.
- Web: zincir modunda liste zincirden okunur (`refreshFromChain`), etiketler yerelde tutulur. `/api/allowlist` Guardian oturumu ister; Phantom imzası verilirse `verifyOwnerSignedInstruction` ile doğrulanır. Demo adresleri `src/lib/demo-addresses.ts` içinde (rastgele anahtarlar). Yeni senaryo `stolen_key`: sunucuyu atlayıp kontratı doğrudan çağırır (simülasyon modunda `simulateProgramFastPath` aynı kuralları uygular).
- Temizlik (Gemini'den kalanlar): Supabase (paket, şema, mirror kodu), devnet seçeneği, sesli komut ve mikrofon, sahte "biyometrik" animasyon, pazarlama bandı, `PROJECT_PLAN.md`, eski deploy/sync script'leri çıkarıldı. Yedek: `C:\Users\mehmet\Desktop\agentguard-yedek-2026-11-28`.
- Önceki işler: Guardian PIN 2FA ve tüm API'lerin gizlenmesi, zincir hatalarının gösterilmesi (`failed`), Phantom imzasının zincirde doğrulanması, `reason` alanının 64 bayta kesilmesi, PendingTx kapanınca rent'in iadesi, `expire_pending_tx`, treasury rent kontrolü.

## Çalıştırma
```bash
cd apps/web && npm install && npm run dev      # 0.0.0.0:3000 (telefondan /guardian)
npx tsc --noEmit -p .                           # tür kontrolü
```

## Kontrat derleme (WSL Ubuntu)
- `scripts/build-and-test.sh`: kaynakları Windows'tan `~/agentguard-build`'e kopyalar (tek yönlü), `anchor build` + `anchor test --skip-build --provider.cluster localnet` çalıştırır, sonra `.so` ve IDL'i geri kopyalar. 9/9 test geçiyor.
- `scripts/deploy-testnet.sh`: yalnızca deploy eder (**sormadan çalıştırma**). Program anahtarı: WSL `~/agentguard-build/target/deploy/agentguard-keypair.json`.
- **Tuzak**: platform-tools cargo 1.84 olduğu için edition2024 crate'leri derlenmez. Çözüm olarak `rust-version = "1.84"` tanımlı, `blake3 1.8.2` ve `ahash 0.8.11` pinli. `Cargo.lock`'u körlemesine güncelleme.
- Bash heredoc'ları bu ortamda Türkçe kesme işareti içeren metinlerde bozuluyor. Düzenleme script'lerini önce dosyaya yaz.

## Uçtan uca test (testnet'e yüklemeden)
1. WSL: `solana-test-validator --reset --quiet --ledger /tmp/ag-ledger --bpf-program Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK /mnt/c/Users/mehmet/Desktop/agentguard/target/deploy/agentguard.so`
2. Web'i env ile başka bir portta çalıştır (`.env.local` oluşturma): `NEXT_PUBLIC_SOLANA_RPC_URL=http://localhost:8899 NEXT_PUBLIC_AGENTGUARD_PROGRAM_ID=Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK npx next dev --hostname 127.0.0.1 --port 3108`. Simülasyon testinde de RPC'yi localhost'a ver ki testnet'e istek gitmesin.
3. Önce `apps/web/.agentguard-state.json`'u yedekle, bitince geri yükle. Dev sunucu çalışırken dosya düzenleme (HMR sırasında anlık 404 verir).
4. 2026-11-28 sonuçları:
   - Cüzdan girişi uçtan uca testi zincirde 46/46, simülasyonda 38/38 geçti. Kapsam: iki cüzdan, aralarındaki izolasyon, imza doğrulama, agent anahtarı, çıkışta canlı akışın kesilmesi.
   - `next build` temiz.
   - Test betiği scratchpad'deydi (`e2e-wallet.cjs`). Kullanıcıyı bir Keypair ile taklit ediyor; giriş mesajını ve sahip işlemlerini kendisi imzalıyor.

## Gizli / yerel dosyalar (gitignore'da)
- `apps/web/.agentguard-demo-keys.json`: agent anahtarı (içindeki eski demo owner anahtarı artık kullanılmıyor)
- `apps/web/.agentguard-secrets.json`: agent API anahtarı (`agentKey`)
- `apps/web/.agentguard-state.json`: demo durumu

## Açık işler
- Gerçek Phantom eklentisiyle (mesaj imzalama + işlem imzası) tıklayarak giriş ve gerçek testnet henüz denenmedi.
- Arayüz tarayıcıda görsel olarak kontrol edilmedi (Chrome eklentisi bağlı değildi). Sayfalar 200 dönüyor, build temiz.
- Drive'daki zip (`AgentGuard/agentguard-2026-11-28.zip`) bu değişikliklerden önceki sürüm.
