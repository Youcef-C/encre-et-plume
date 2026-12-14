import StaffGate from '../../components/StaffGate';

// F-24 F5: private surface — never indexed.
export const metadata = { robots: { index: false, follow: false } };
// Stub — real content arrives in PE-7.
export default function EspaceRedactionPage() {
  return (
    <StaffGate role="maintainer">
      <section style={{ padding: '60px 28px', maxWidth: 900, margin: '0 auto' }}>
        <div className="ep-eyebrow" style={{ marginBottom: 6 }}>
          Rédaction
        </div>
        <h1 className="ep-page-title" style={{ marginBottom: 16 }}>
          Espace rédaction
        </h1>
        <div className="ep-card" style={{ padding: 17 }}>
          <p style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 500, margin: 0 }}>À venir (PE-7).</p>
        </div>
      </section>
    </StaffGate>
  );
}
