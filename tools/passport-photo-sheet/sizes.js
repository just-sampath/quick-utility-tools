export const CHECKED_ON = "23 December 2026";

export const CUSTOM_LIMITS = { min: 15, max: 90 };

export const PHOTO_SIZES = [
  {
    id: "in-passport",
    label: "Indian passport",
    w: 35,
    h: 45,
    head: { min: 36, max: 38 },
    rule: "The page asks for a white background and a face that fills 80 to 85% of the photo, which is about 36 to 38 mm of its height. At a Passport Seva Kendra only children under 4 need a printed photo.",
    source: "Passport Seva",
    url: "https://services1.passportindia.gov.in/AppOnlineProject/pdf/GUIDELINES%20FOR%20CAPTURING%20PHOTOGRAPHS%20FOR%20MINORS_v2.1.pdf",
  },
  {
    id: "in-pan",
    label: "PAN card form",
    w: 25,
    h: 35,
    rule: "The form takes two recent colour photos with a white background. The page gives no head size.",
    source: "Protean, PAN services",
    url: "https://tinpan.proteantech.in/faqs/pan/faq-pan-procedure.html",
  },
  {
    id: "in-oci",
    label: "OCI card",
    w: 51,
    h: 51,
    head: { min: 25, max: 35, eyes: 32 },
    rule: "The page asks for a plain light background and a head of 25 to 35 mm from the top of the hair to the chin.",
    source: "OCI Services",
    url: "https://ociservices.gov.in/onlineOCI/images/Photo-Spec-FINAL.pdf",
  },
  {
    id: "us",
    label: "US passport or visa",
    w: 51,
    h: 51,
    head: { min: 25, max: 35, eyes: 32 },
    rule: "The page asks for a head of 25 to 35 mm from the top of the hair to the chin, with the eyes 28 to 35 mm above the bottom edge.",
    source: "US Department of State",
    url: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos/photo-composition-template.html",
  },
  {
    id: "uk-passport",
    label: "UK passport",
    w: 35,
    h: 45,
    head: { min: 29, max: 34 },
    rule: "The page asks for a head of 29 to 34 mm from crown to chin, a plain cream or light grey background and a print with no border.",
    source: "GOV.UK",
    url: "https://www.gov.uk/photos-for-passports/photo-requirements",
  },
  {
    id: "schengen",
    label: "Schengen visa",
    w: 35,
    h: 45,
    rule: "The size comes from the Czech foreign ministry, which asks for at least 13 mm from the eyes to the bottom of the chin. Check the country you apply to.",
    source: "Czech Ministry of Foreign Affairs",
    url: "https://mzv.gov.cz/jnp/en/information_for_aliens/supporting_documents_overview/photo.html",
  },
];

export function headGuide(size) {
  if (!size.head) return null;
  const height = (size.head.min + size.head.max) / 2;
  const middle = size.head.eyes ? size.h - size.head.eyes : size.h / 2;
  return { x: size.w / 2, y: middle, w: height * 0.74, h: height };
}
