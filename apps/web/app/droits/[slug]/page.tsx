// CS-11 — "/droits/[slug]": the rights & licence of a project for a FORMER co-author. They keep the rights of what
// they created (credited contribution, CPI L113-3) but not the Studio, so the section lives here on its own: read the
// agreement and its history, accept or not. The API enforces who may read (rights-holders only).
import DroitsLicence from '../../../components/projet/DroitsLicence';

export const metadata = { title: 'Droits & licence' };

export default async function DroitsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '24px 14px 48px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <h1 className="ep-page-title" style={{ fontSize: 34, margin: 0 }}>
        Droits &amp; licence
      </h1>
      <DroitsLicence slug={slug} />
    </main>
  );
}
