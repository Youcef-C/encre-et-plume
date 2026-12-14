import type { Metadata } from 'next';
import MonActiviteClient from '../../components/actionlog/MonActiviteClient';

export const metadata: Metadata = { title: 'Mon activité', robots: { index: false, follow: false } };

export default function MonActivitePage() {
  return <MonActiviteClient />;
}
