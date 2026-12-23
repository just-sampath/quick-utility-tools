function pdfHasObjectStreams(bytes) {
  const word = [47, 79, 98, 106, 83, 116, 109];
  for (let at = bytes.indexOf(47); at >= 0; at = bytes.indexOf(47, at + 1)) {
    if (word.every((code, i) => bytes[at + i] === code)) return true;
  }
  return false;
}
