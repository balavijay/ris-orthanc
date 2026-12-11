import { redirect } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { getSessionUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();
  if (!user) {
    redirect('/login');
  }

  return <AppShell user={user}>{children}</AppShell>;
}
