import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'DocFlow - Recrutamento Auditável & HR Console',
  description: 'DocFlow Talent ATS, Ártemis AI Assistant & HR Console',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" className={inter.variable}>
      <body className="font-sans bg-[#f4f6f9] text-[#1e293b] antialiased overflow-hidden h-screen w-screen flex flex-col">
        {children}
      </body>
    </html>
  );
}
