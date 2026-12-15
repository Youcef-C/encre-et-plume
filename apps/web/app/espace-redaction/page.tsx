import StaffGate from '../../components/StaffGate';
import RedactionDesk from '../../components/redaction/RedactionDesk';

// F-24 F5: private surface, never indexed.
export const metadata = { robots: { index: false, follow: false } };

export default function EspaceRedactionPage() {
  return (
    <StaffGate role="maintainer">
      <RedactionDesk />
    </StaffGate>
  );
}
