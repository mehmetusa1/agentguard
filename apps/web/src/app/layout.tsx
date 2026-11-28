import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { PwaRegistrar } from "@/components/PwaRegistrar";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "AgentGuard — AI Agent Sesli 2FA Kalkanı (Solana Testnet)",
  description:
    "Bankaların şüpheli işlemde arayıp sesli onay istemesinin Solana + AI Agent hali. On-chain PolicyVault PDA + Sesli Guardian PWA.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "AgentGuard",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#0042a6",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr" className={`${jakarta.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-dvh bg-[#f5f6f8] text-[#003b95] antialiased selection:bg-[#0042a6] selection:text-white">
        <PwaRegistrar />
        {children}
      </body>
    </html>
  );
}
