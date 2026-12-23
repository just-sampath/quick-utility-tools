export const RULES_READ = "23 December 2026";

const UPSC_SOURCE = {
  title: "UPSC, Instructions for uploading the photo and signature",
  url: "https://upsconline.nic.in/caf/assets/PDF/instruction-photo-signature-upload-upsc.pdf",
};

const BANK_SOURCES = [
  {
    title: "IBPS PO/MT-XVI notification, 30 June 2026, Annexure III",
    url: "https://www.ibps.in/wp-content/uploads/Detailed-Notification_CRP-PO-XVI_Final_V1_30.06.2026.pdf",
  },
  {
    title: "SBI PO upload guidelines, June 2026",
    url: "https://ibpsreg.ibps.in/sbipojun26/uploads/loadpdf.php?file=k7m5p+fQ15e7vNTj0NPa2JucmdWyp5rXppSo3aRx&t=zLjIrOLC1Ni005njxc8%3D",
  },
  {
    title: "RBI upload guidelines, August 2026",
    url: "https://ibpsreg.ibps.in/rbiocsgaug26/uploads/loadpdf.php?file=k7m5p+fQ15e6vNTixNzMy97NnJt9sc%2FKYaao1bWrpok%3D&t=1LHArOLA2di0yczXwNDa083LmNWypw%3D%3D",
  },
];

export const PRESETS = {
  "upsc-photo": {
    title: "UPSC photo",
    width: 700,
    height: 900,
    minKB: 20,
    maxKB: 200,
    fileName: "photo.jpg",
    sizeNote: "UPSC gives no pixel size for the photo, so this uses 700 × 900 px in passport shape.",
    tips: [
      "Use a recent color photo on a plain white background, with nothing signed on it.",
      "Look straight at the camera with both ears visible. Your face should fill about three quarters of the photo.",
      "The form also takes a live photo and compares it with this one.",
    ],
    sources: [UPSC_SOURCE],
  },
  "upsc-signature": {
    title: "UPSC signature",
    width: 480,
    height: 480,
    minSide: 350,
    maxSide: 500,
    minKB: 20,
    maxKB: 100,
    fileName: "signature.jpg",
    sizeNote: "UPSC asks for 350 to 500 px, so this uses 480 px on both sides.",
    tips: [
      "Sign three times, one below the other, in black ink on plain white paper. Leave a gap between them.",
      "Keep all three signatures inside the frame, upright and clear.",
    ],
    sources: [UPSC_SOURCE],
  },
  "ssc-signature": {
    title: "SSC signature",
    width: 709,
    height: 236,
    dpi: 300,
    minKB: 10,
    maxKB: 20,
    sizeNote: "SSC asks for about 6.0 × 2.0 cm. At the 300 DPI its form shows, that is 709 × 236 px.",
    tips: [
      "Fill the frame with the signature and keep it level. SSC rejects blurred and very small signatures.",
      "SSC forms take your photo with the camera while you apply, so only the signature is a file.",
    ],
    sources: [
      {
        title: "SSC Stenographers LDCE 2026 notice, 17 November 2026",
        url: "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_STENO-LDC_2026.pdf",
      },
      {
        title: "SSC CHSL 2026 notice, 7 September 2026, para 9.6",
        url: "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/notice_of_adv_chsl_2026.pdf",
      },
    ],
  },
  "bank-photo": {
    title: "Bank photo (IBPS, SBI, RBI)",
    width: 200,
    height: 230,
    dpi: 200,
    minKB: 20,
    maxKB: 50,
    sizeNote: "200 × 230 px is the size these notices prefer.",
    tips: [
      "Use a recent passport style color photo on a light background, white if you can.",
      "Look straight at the camera. No cap, dark glasses, shadows or red eye.",
      "The form also takes a live photo.",
    ],
    sources: BANK_SOURCES,
  },
  "bank-signature": {
    title: "Bank signature (IBPS, SBI, RBI)",
    width: 140,
    height: 60,
    dpi: 200,
    minKB: 10,
    maxKB: 20,
    sizeNote: "140 × 60 px is the size these notices prefer.",
    tips: [
      "Sign in black ink on white paper, not in capital letters.",
      "Crop close to the signature, since the picture is small.",
    ],
    sources: BANK_SOURCES,
  },
};

export const presetFor = (form, kind) => PRESETS[`${form}-${kind}`] || null;

export function byteLimits({ minKB, maxKB }) {
  return { min: Math.ceil((minKB || 0) * 1024), max: Math.floor(maxKB * 1000) };
}
