import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Reset Password',
  description: 'Set a new password for your sovereign self-hosted Guildly account.',
  openGraph: {
    title: 'Reset Password — Guildly',
    description: 'Set a new password for your sovereign self-hosted Guildly account.',
  },
};

export default function ResetPasswordLayout({ children }: { children: ReactNode }) {
  return children;
}
