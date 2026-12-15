// Studio 5F — "/projet/[slug]/publier" « Mettre en ligne » for the current chapter (`?ch=`). The Studio
// layout fetches the workspace and draws the bar + tab row; this route only mounts the screen.
import Publier from '../../../../components/studio/Publier';

export default function PublierPage() {
  return <Publier />;
}
