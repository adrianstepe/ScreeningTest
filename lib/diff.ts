export type DiffPart = {
  type: "equal" | "substitution" | "deletion" | "insertion";
  ref?: string;
  candidate?: string;
};

function words(text: string) {
  return text
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function wordDiff(reference: string, candidate: string) {
  const ref = words(reference);
  const hyp = words(candidate);
  const dp: number[][] = Array.from({ length: ref.length + 1 }, () => Array.from({ length: hyp.length + 1 }, () => 0));

  for (let i = 1; i <= ref.length; i += 1) dp[i][0] = i;
  for (let j = 1; j <= hyp.length; j += 1) dp[0][j] = j;

  for (let i = 1; i <= ref.length; i += 1) {
    for (let j = 1; j <= hyp.length; j += 1) {
      if (ref[i - 1] === hyp[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]) + 1;
      }
    }
  }

  const parts: DiffPart[] = [];
  let i = ref.length;
  let j = hyp.length;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && ref[i - 1] === hyp[j - 1]) {
      parts.push({ type: "equal", ref: ref[i - 1], candidate: hyp[j - 1] });
      i -= 1;
      j -= 1;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      parts.push({ type: "substitution", ref: ref[i - 1], candidate: hyp[j - 1] });
      i -= 1;
      j -= 1;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      parts.push({ type: "deletion", ref: ref[i - 1] });
      i -= 1;
    } else {
      parts.push({ type: "insertion", candidate: hyp[j - 1] });
      j -= 1;
    }
  }

  return parts.reverse();
}
