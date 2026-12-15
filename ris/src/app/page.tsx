import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const user = await getSessionUser();
  if (user) {
    redirect(user.role === 'SCHEDULING_COORDINATOR' ? '/schedule' : '/dashboard');
  }
  redirect('/login');
}
