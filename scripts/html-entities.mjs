// Decode the handful of HTML entities Next.js emits in <title> text.
// One pass over the string, so "&amp;lt;" decodes to "&lt;" (not "<").
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'" };

export const decodeEntities = (s) =>
  s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, name) => NAMED[name]);
