import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import './globals.css';
import ToastContainer from '@/components/ui/Toast';
import FontProvider from '@/components/ui/FontProvider';

export const metadata: Metadata = {
  title: 'Food Port POS',
  description: 'Order from your favourite booths at Food Port',
  manifest: '/manifest.json',
};

export const viewport: Viewport = {
  themeColor: '#F1E8DF',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body className="min-h-full bg-brand-bg text-brand-white font-body antialiased">
        <FontProvider />
        {children}
        <ToastContainer />
        <a
          href="https://sapiensstation.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="fixed bottom-3 right-3 z-[60] flex items-center gap-1.5 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] transition-opacity duration-300 hover:opacity-75"
          style={{
            background: '#173F35',
            color: '#E4B16B',
            border: '1px solid #E4B16B',
          }}
        >
          made with <span className="text-xs">♥</span> by Sapiens Station
        </a>
        <Script id="sw-register" strategy="afterInteractive">
          {`if ('serviceWorker' in navigator) { navigator.serviceWorker.register('/sw.js').catch(() => {}); }`}
        </Script>
      </body>
    </html>
  );
}
