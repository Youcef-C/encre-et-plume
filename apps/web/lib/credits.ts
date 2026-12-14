// The ONE label map for a work credit (WorkCreator.role → « dessin », « scénario »…). Shared so the
// œuvre hero, the home hero and the Studio never drift. `lettreur` arrived with the Studio Groupe rework.
export const CREDIT_ROLE: Record<string, string> = {
  scenariste: 'scénario',
  dessinateur: 'dessin',
  lettreur: 'lettrage',
};

export const creditLabel = (role: string): string => CREDIT_ROLE[role] ?? role;
