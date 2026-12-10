// Fictional people for the staging twin and the tests (never real people; scripts/check.mjs allows only these).
// role: editor (staging only: production Editors come from OWNER_EMAILS) | contributor (with a lane) | viewer.
// Gail is a guest (no Yondr account): she signs in with an invite link, as the real external designer does.
export const TEST_PEOPLE = {
  owner: { email: 'olive.owner@overyondr.com', name: 'Olive Owner', role: 'editor', lane: null, kind: 'staff' },
  maker: { email: 'mae.maker@overyondr.com', name: 'Mae Maker', role: 'contributor', lane: 'sr_designer', kind: 'staff' },
  staff: { email: 'cy.staff@overyondr.com', name: 'Cy Staff', role: 'viewer', lane: null, kind: 'staff' },
  guest: { email: 'gail.guest@example.com', name: 'Gail Guest', role: 'contributor', lane: 'tess', kind: 'guest' },
};
// Signed in with a test session but not on the schedule (checks the "no access" page).
export const OUTSIDER = 'out.sider@overyondr.com';
// People who can use the staging test sign-in (Yondr addresses only; the guest uses an invite link).
export const TEST_EMAILS = [...Object.values(TEST_PEOPLE).filter((p) => p.kind === 'staff').map((p) => p.email), OUTSIDER];
export const testPerson = (email) => Object.values(TEST_PEOPLE).find((p) => p.email === email) || null;
