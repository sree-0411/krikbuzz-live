import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AuthProvider } from "@/components/AuthProvider";
import { Header } from "@/components/Header";
import { ServiceWorker } from "@/components/ServiceWorker";

export const metadata: Metadata = {
  title: "Krikbuzz Live",
  description: "A live cricket match centre with ball-by-ball scores, predictions, chat and AI commentary.",
  appleWebApp: { capable: true, title: "Krikbuzz", statusBarStyle: "black-translucent" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0d1527" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <AuthProvider>
          <Header />
          <main id="main" className="container">
            {children}
          </main>
        </AuthProvider>
        <ServiceWorker />
      </body>
    </html>
  );
}
