import type { Metadata, Viewport } from 'next';
import './globals.css';
import { GlobalScannerProvider } from '@/components/GlobalScannerProvider';
import { SessionProvider } from '@/components/providers/SessionProvider';
import { ToastProvider } from '@/components/providers/ToastProvider';

export const metadata: Metadata = {
  title: 'PUP Bataan - Automated Gate Pass & Barrier System',
  description: 'Automated vehicle gate pass, barrier access control and campus security system',
  icons: { icon: '/logo200.svg' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#7A0010',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#fdf0f3] text-slate-900 antialiased">
        <ToastProvider>
          <SessionProvider>
            <GlobalScannerProvider>{children}</GlobalScannerProvider>
          </SessionProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
