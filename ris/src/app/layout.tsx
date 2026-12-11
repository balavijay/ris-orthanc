import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MetroHealth RIS / PACS — Clinical Imaging Portal',
  description:
    'Hospital Radiology Information System integrated with Orthanc Active & Archive PACS',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
