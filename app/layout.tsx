import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Wellness Agent',
  description: 'Health Coach Agent + Safety Reviewer',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // suppressHydrationWarning: некоторые браузерные расширения добавляют свои
  // атрибуты (dir, cz-shortcut-listen и т.п.) в <html>/<body> до гидрации React.
  // className="dark" — приложение всегда в тёмной теме (см. globals.css).
  return (
    <html lang="ru" className="dark" suppressHydrationWarning>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}