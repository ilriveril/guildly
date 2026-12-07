import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Join Guild',
  description: 'Accept your invite or set up your sovereign self-hosted Guildly instance.',
  openGraph: {
    title: 'You’ve Been Invited to Guildly',
    description: 'Accept your invite to join this sovereign self-hosted community workspace.',
  },
};

export default function RegisterLayout({ children }: { children: ReactNode }) {
  return children;
}
