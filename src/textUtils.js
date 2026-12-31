/**
 * Text utilities:
 * 1. Character/token-level diff engine for Chinese & bilingual text
 * 2. Edit change ratio calculation for anti-AI-slop protection
 * 3. Book-wide locked glossary consistency checker
 */

function tokenizeForDiff(text) {
  if (!text) return [];
  // Group ASCII/Greek/Latin words as tokens; split CJK chars & punctuation individually for fine-grained Chinese diff
  return text.match(/[A-Za-z0-9_\u0370-\u03ff\u1f00-\u1fff]+|\s+|./gu) || [];
}

function computeDiff(oldText = '', newText = '') {
  if (oldText === newText) {
    return {
      segments: oldText ? [{ type: 'equal', text: oldText }] : [],
      addedChars: 0,
      removedChars: 0,
      changeRatio: 0,
    };
  }

  const a = tokenizeForDiff(oldText);
  const b = tokenizeForDiff(newText);

  // Guard against extremely large inputs in O(N*M): fall back to sentence chunking if huge
  const MAX_CELLS = 180000;
  let tokensA = a;
  let tokensB = b;
  if (a.length * b.length > MAX_CELLS) {
    tokensA = oldText.split(/(?<=[。？！；，,.!?;:\n])/u).filter(Boolean);
    tokensB = newText.split(/(?<=[。？！；，,.!?;:\n])/u).filter(Boolean);
  }

  const n = tokensA.length;
  const m = tokensB.length;

  // Trim common prefix and suffix for speed
  let prefix = 0;
  while (prefix < n && prefix < m && tokensA[prefix] === tokensB[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    tokensA[n - 1 - suffix] === tokensB[m - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = tokensA.slice(prefix, n - suffix);
  const midB = tokensB.slice(prefix, m - suffix);
  const na = midA.length;
  const nb = midB.length;

  // LCS DP on middle slice
  const dp = Array.from({ length: na + 1 }, () => new Uint16Array(nb + 1));
  for (let i = na - 1; i >= 0; i--) {
    for (let j = nb - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const rawSegs = [];
  if (prefix > 0) {
    rawSegs.push({ type: 'equal', text: tokensA.slice(0, prefix).join('') });
  }

  let i = 0;
  let j = 0;
  while (i < na && j < nb) {
    if (midA[i] === midB[j]) {
      rawSegs.push({ type: 'equal', text: midA[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rawSegs.push({ type: 'del', text: midA[i] });
      i++;
    } else {
      rawSegs.push({ type: 'ins', text: midB[j] });
      j++;
    }
  }
  while (i < na) {
    rawSegs.push({ type: 'del', text: midA[i++] });
  }
  while (j < nb) {
    rawSegs.push({ type: 'ins', text: midB[j++] });
  }

  if (suffix > 0) {
    rawSegs.push({ type: 'equal', text: tokensA.slice(n - suffix).join('') });
  }

  // Merge adjacent segments of same type
  const segments = [];
  let addedChars = 0;
  let removedChars = 0;
  for (const seg of rawSegs) {
    if (!seg.text) continue;
    if (seg.type === 'ins') addedChars += seg.text.length;
    if (seg.type === 'del') removedChars += seg.text.length;
    const last = segments[segments.length - 1];
    if (last && last.type === seg.type) {
      last.text += seg.text;
    } else {
      segments.push({ ...seg });
    }
  }

  const baseLen = Math.max(1, oldText.length, newText.length);
  const changeRatio = Math.min(1, Number(((addedChars + removedChars) / (baseLen * 1.4)).toFixed(3)));

  return { segments, addedChars, removedChars, changeRatio };
}

function splitAlternatives(str) {
  if (!str) return [];
  return str
    .split(/[\/／、;；]/)
    .map((s) => s.replace(/（[^）]*）|\([^)]*\)/g, '').trim())
    .filter((s) => s.length >= 2);
}

/**
 * Check if a proposed Chinese translation violates any locked glossary term
 * that is present in the original paragraph or base Chinese text.
 */
function checkGlossaryConsistency(originalText, baseTranslation, proposedTranslation, lockedTerms) {
  const warnings = [];
  const origLower = (originalText || '').toLowerCase();
  const baseStr = baseTranslation || '';
  const propStr = proposedTranslation || '';

  for (const term of lockedTerms) {
    if (!term.is_locked) continue;
    const origVariants = splitAlternatives(term.original_term).map((v) => v.toLowerCase());
    const stdVariants = splitAlternatives(term.standard_translation);
    if (!stdVariants.length) continue;

    // Was this term relevant to this paragraph?
    const inOriginal = origVariants.some((v) => v.length >= 3 && origLower.includes(v));
    const inBase = stdVariants.some((v) => v.length >= 2 && baseStr.includes(v));

    if (inOriginal || inBase) {
      const presentInProposed = stdVariants.some((v) => propStr.includes(v));
      if (!presentInProposed) {
        warnings.push({
          term_id: term.id,
          original_term: term.original_term,
          standard_translation: term.standard_translation,
          rationale: term.rationale,
          trigger: inBase ? '原译文已使用标准术语，本次修改移除了该译名' : '原文包含该锁定术语，但新译文中未检出对应标准译名',
        });
      }
    }
  }
  return warnings;
}

/**
 * Evaluate Anti-AI-Slop & Quality Control rules (PRD 4.5)
 */
function evaluateProposalRisk({ user, paragraph, proposedText, reasonCategory, reasonNote, diff }) {
  const reasons = [];

  if (user.is_throttled) {
    reasons.push('该账号目前处于风控限流观察期，提交内容自动转入编辑待审队列');
  }

  const isHumanRefined = ['已初校', '已定稿', '争议中'].includes(paragraph.status);
  if (isHumanRefined && diff.changeRatio >= 0.65 && paragraph.current_translation.length >= 30) {
    reasons.push(`禁止整段大幅替换覆盖已有人工精校内容（修改幅度 ${Math.round(diff.changeRatio * 100)}% ≥ 65%）`);
  }

  if (diff.changeRatio >= 0.45 && (!reasonNote || reasonNote.trim().length < 8)) {
    reasons.push(`修改幅度较大（${Math.round(diff.changeRatio * 100)}%）但未填写有效说明理由（需至少 8 字），自动转入编辑风控待审`);
  }

  if (proposedText.trim().length < Math.max(4, paragraph.current_translation.length * 0.2)) {
    reasons.push('提交译文长度相对原段落异常骤减，疑似误删或低质提交');
  }

  return {
    isRiskHold: reasons.length > 0,
    riskReason: reasons.join('；'),
  };
}

module.exports = {
  computeDiff,
  checkGlossaryConsistency,
  evaluateProposalRisk,
  splitAlternatives,
};
