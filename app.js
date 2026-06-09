const DATA_URLS = [
  "data/reading_real_exams.json",
  "data/writing_translation_real_exams.json",
  "data/listening_practice.json",
];
const STORAGE_KEY = "cet6-reading-practice-progress-v1";
const HISTORY_KEY = "cet6-practice-history-v1";
const USER_STATE_API = "/api/user-state";
const SCORE_VERSION = 2;
const HAS_LOCAL_SERVER = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
const LISTENING_SCORE_RULES = [
  { id: "long-conversation", label: "长对话", start: 1, end: 8, weight: 56.8 },
  { id: "passage", label: "听力篇章", start: 9, end: 15, weight: 49.7 },
  { id: "lecture", label: "讲话/报道/讲座", start: 16, end: 25, weight: 142.0 },
];

let appData = null;
let currentPractice = null;
let timerSeconds = 8 * 60;
let timerTotalSeconds = 8 * 60;
let timerHandle = null;
let currentAnswerTarget = null;
let currentExamPartIndex = 0;
let serverSyncHandle = null;

const els = {
  setList: document.getElementById("setList"),
  emptyState: document.getElementById("emptyState"),
  practiceView: document.getElementById("practiceView"),
  practiceTitle: document.getElementById("practiceTitle"),
  practiceMeta: document.getElementById("practiceMeta"),
  contentPanelTitle: document.getElementById("contentPanelTitle"),
  passage: document.getElementById("passage"),
  sourcePanelTitle: document.getElementById("sourcePanelTitle"),
  sourceList: document.getElementById("sourceList"),
  answerCard: document.getElementById("answerCard"),
  answerSheet: document.getElementById("answerSheet"),
  resultCard: document.getElementById("resultCard"),
  scoreLine: document.getElementById("scoreLine"),
  analysisTable: document.getElementById("analysisTable"),
  submitPractice: document.getElementById("submitPractice"),
  timer: document.getElementById("timer"),
  timerDisplay: document.getElementById("timerDisplay"),
  timerProgress: document.getElementById("timerProgress"),
  startTimer: document.getElementById("startTimer"),
  pauseTimer: document.getElementById("pauseTimer"),
  resetTimer: document.getElementById("resetTimer"),
  toggleSplitView: document.getElementById("toggleSplitView"),
  toggleReadingMode: document.getElementById("toggleReadingMode"),
  openDataOverview: document.getElementById("openDataOverview"),
  closeDataOverview: document.getElementById("closeDataOverview"),
  dataOverviewModal: document.getElementById("dataOverviewModal"),
  dataOverviewContent: document.getElementById("dataOverviewContent"),
  resetProgress: document.getElementById("resetProgress"),
  openLlmSettings: document.getElementById("openLlmSettings"),
  closeLlmSettings: document.getElementById("closeLlmSettings"),
  llmSettingsModal: document.getElementById("llmSettingsModal"),
  llmBaseUrl: document.getElementById("llmBaseUrl"),
  llmModel: document.getElementById("llmModel"),
  llmApiKey: document.getElementById("llmApiKey"),
  saveLlmConfig: document.getElementById("saveLlmConfig"),
  llmConfigStatus: document.getElementById("llmConfigStatus"),
};

function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveProgress(progress) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  if (HAS_LOCAL_SERVER) queueServerStateSync();
}

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveHistory(history) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-300)));
  if (HAS_LOCAL_SERVER) queueServerStateSync();
}

function mergeProgress(localProgress, serverProgress) {
  const merged = { ...(serverProgress || {}) };
  Object.entries(localProgress || {}).forEach(([id, localState]) => {
    if (isAccidentalTestProgress(id, localState)) return;
    const serverState = merged[id];
    const localTime = Date.parse(localState?.updatedAt || "");
    const serverTime = Date.parse(serverState?.updatedAt || "");
    merged[id] = !serverState || localTime >= serverTime
      ? { ...serverState, ...localState }
      : { ...localState, ...serverState };
  });
  return merged;
}

function mergeHistory(localHistory, serverHistory) {
  const byId = new Map();
  [...(localHistory || []), ...(serverHistory || [])].forEach((record) => {
    if (isAccidentalTestRecord(record)) return;
    const id = record?.id || `${record?.practiceId || "record"}-${record?.savedAt || Math.random()}`;
    const existing = byId.get(id);
    const existingTime = Date.parse(existing?.updatedAt || existing?.savedAt || "");
    const recordTime = Date.parse(record?.updatedAt || record?.savedAt || "");
    if (!existing || recordTime >= existingTime) byId.set(id, { ...record, id });
  });
  return Array.from(byId.values())
    .sort((a, b) => Date.parse(a.savedAt || "") - Date.parse(b.savedAt || ""))
    .slice(-500);
}

function isAccidentalTestRecord(record) {
  const responses = record?.examResponses || {};
  return record?.practiceId === "exam-2025.06-3"
    && (responses.writing || "").includes("quick mock writing response for save testing")
    && (responses.translation || "").includes("quick translation response for save testing");
}

function isAccidentalTestProgress(id, state) {
  const responses = state?.examResponses || {};
  return id === "exam-2025.06-3"
    && (responses.writing || "").includes("quick mock writing response for save testing")
    && (responses.translation || "").includes("quick translation response for save testing");
}

async function loadServerState() {
  try {
    const response = await fetch(USER_STATE_API, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch {
    return { progress: {}, history: [] };
  }
}

async function syncServerStateNow() {
  try {
    await fetch(USER_STATE_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        progress: loadProgress(),
        history: loadHistory(),
      }),
    });
  } catch {
    // Local storage remains the primary fallback if the server is unavailable.
  }
}

function queueServerStateSync() {
  clearTimeout(serverSyncHandle);
  serverSyncHandle = setTimeout(syncServerStateNow, 250);
}

async function hydrateUserState() {
  if (!HAS_LOCAL_SERVER) return;
  const serverState = await loadServerState();
  const mergedProgress = mergeProgress(loadProgress(), serverState.progress);
  const mergedHistory = mergeHistory(loadHistory(), serverState.history);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedProgress));
  localStorage.setItem(HISTORY_KEY, JSON.stringify(mergedHistory.slice(-500)));
  await syncServerStateNow();
}

function appendHistoryRecord(record) {
  const history = loadHistory();
  history.push({
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    savedAt: new Date().toISOString(),
    ...record,
  });
  saveHistory(history);
}

function recomputeHistoryScores() {
  const history = loadHistory();
  if (!history.length || !appData) return;
  let changed = false;
  const practices = Object.fromEntries(getAllPractices().map((practice) => [practice.id, practice]));
  const nextHistory = history.map((record) => {
    if (record.scoreVersion === SCORE_VERSION) return record;
    const practice = practices[record.practiceId];
    if (!practice || !record.userAnswers) return record;
    const userAnswers = record.userAnswers || {};
    const summary = getObjectiveSummary(practice, userAnswers);
    const next = {
      ...record,
      correct: summary.correct,
      wrong: summary.wrong,
      percent: summary.percent,
      scoreVersion: SCORE_VERSION,
    };
    if (practice.type === "listening") {
      const weighted = calculateListeningScore(practice, userAnswers);
      next.score = summary.correct;
      next.total = summary.total;
      next.weightedScore = Number(weighted.weightedScore.toFixed(1));
      next.weightedTotal = weighted.weightedTotal;
      changed = true;
    } else if (isExamSuite(practice)) {
      const weighted = calculateExamObjectiveScore(practice, userAnswers);
      const subjectiveScore = Number(record.subjectiveScore);
      next.score = summary.correct;
      next.total = summary.total;
      next.weightedScore = Number(weighted.objectiveScore.toFixed(1));
      next.weightedTotal = weighted.objectiveTotal;
      if (Number.isFinite(subjectiveScore)) {
        next.estimatedTotalScore = Number((weighted.objectiveScore + subjectiveScore).toFixed(1));
        next.estimatedTotal = 710;
      } else {
        delete next.estimatedTotalScore;
        delete next.estimatedTotal;
      }
      changed = true;
    }
    return next;
  });
  if (changed) saveHistory(nextHistory);
}

function patchLatestHistoryRecord(practiceId, patch) {
  const history = loadHistory();
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].practiceId === practiceId) {
      history[index] = {
        ...history[index],
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      saveHistory(history);
      return;
    }
  }
}

function getObjectiveSummary(practice, userAnswers) {
  const numbers = getQuestionNumbers(practice);
  const correct = numbers.filter((num) => practice.answers?.[num] === userAnswers[num]).length;
  return {
    correct,
    total: numbers.length,
    wrong: numbers.length - correct,
    percent: numbers.length ? Math.round((correct / numbers.length) * 100) : 0,
  };
}

function collectVisibleAnswers() {
  const userAnswers = {};
  getAnswerItems().forEach((item) => {
    userAnswers[item.dataset.blank] = item.querySelector("select")?.value || "";
  });
  return userAnswers;
}

function collectAllAnswersForCurrentPractice() {
  if (!currentPractice || isSubjectivePractice(currentPractice)) return {};
  return {
    ...(getPracticeState().userAnswers || {}),
    ...collectVisibleAnswers(),
  };
}

function getPracticeState() {
  if (!currentPractice) return {};
  const progress = loadProgress();
  return progress[currentPractice.id] || {};
}

function patchPracticeState(patch) {
  if (!currentPractice) return;
  const progress = loadProgress();
  progress[currentPractice.id] = {
    ...(progress[currentPractice.id] || {}),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  saveProgress(progress);
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatDirectionText(text) {
  const safe = escapeHtml(text);
  return safe.replace(
    /(Directions?:)([\s\S]*)/i,
    '<span class="direction-label">$1</span><span class="direction-detail">$2</span>'
  );
}

function renderClozeText(text, resolveBlankNumber = (number) => number || "") {
  const placeholders = [];
  const markBlank = (number) => {
    const token = `@@CLOZEBLANK${placeholders.length}@@`;
    placeholders.push({ token, number: resolveBlankNumber(number) });
    return token;
  };
  const markNumberedBlank = (_, number) => markBlank(number);
  const markAnonymousBlank = () => markBlank("");
  let html = formatDirectionText(text)
    .replace(/\/?(?:\\?_)+\/?\s*(2[6-9]|3[0-5])\s*\/?(?:\\?_)+\/?/g, markNumberedBlank)
    .replace(/\/(?:\\?_){2,}\/|(?:\\?_){3,}/g, markAnonymousBlank);
  placeholders.forEach(({ token, number }) => {
    html = html.replaceAll(token, `<span class="blank">${number}</span>`);
  });
  return html;
}

function numberHeading(number) {
  return `<div class="question-number"><strong>${escapeHtml(number)}.</strong></div>`;
}

function optionToken(letter, question = "") {
  const questionAttr = question ? ` data-question="${escapeHtml(question)}"` : "";
  return `<span class="option-token" role="button" tabindex="0" data-option="${escapeHtml(letter)}"${questionAttr}>${escapeHtml(letter)}</span>`;
}

function optionLine(question, letter, text) {
  return `
    <div class="option-line" data-question="${escapeHtml(question)}" data-option="${escapeHtml(letter)}">
      ${optionToken(letter, question)}
      <span>${escapeHtml(text)}</span>
    </div>
  `;
}

function sortedOptionEntries(options) {
  const order = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return Object.entries(options || {}).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}

function isSubjectivePractice(practice) {
  return practice?.type === "writing" || practice?.type === "translation";
}

function isReadingSuite(practice) {
  return practice?.type === "reading_suite";
}

function isExamSuite(practice) {
  return practice?.type === "exam_suite";
}

function getExamPartIndex() {
  if (!isExamSuite(currentPractice)) return 0;
  const saved = Number(getPracticeState().currentExamPartIndex);
  const max = Math.max(0, (currentPractice.sections || []).length - 1);
  if (Number.isInteger(saved)) return Math.min(max, Math.max(0, saved));
  return Math.min(max, Math.max(0, currentExamPartIndex || 0));
}

function getCurrentExamSection() {
  if (!isExamSuite(currentPractice)) return null;
  return currentPractice.sections[getExamPartIndex()] || currentPractice.sections[0] || null;
}

function getSuiteSectionByQuestion(practice, number) {
  if (!isReadingSuite(practice)) return null;
  const key = String(number);
  return practice.sections.find((section) => Object.prototype.hasOwnProperty.call(section.answers || {}, key)) || null;
}

function getExamSectionByQuestion(practice, number) {
  if (!isExamSuite(practice)) return null;
  const key = String(number);
  for (const section of practice.sections) {
    if (Object.prototype.hasOwnProperty.call(section.answers || {}, key)) return section;
    if (isReadingSuite(section)) {
      const readingSection = getSuiteSectionByQuestion(section, key);
      if (readingSection) return readingSection;
    }
  }
  return null;
}

function getMatchingSectionForQuestion(practice, number) {
  if (practice?.type === "matching") return practice;
  if (isReadingSuite(practice)) return getSuiteSectionByQuestion(practice, number)?.type === "matching"
    ? getSuiteSectionByQuestion(practice, number)
    : null;
  if (isExamSuite(practice)) {
    const section = getExamSectionByQuestion(practice, number);
    if (section?.type === "matching") return section;
    if (isReadingSuite(section)) return getSuiteSectionByQuestion(section, number)?.type === "matching"
      ? getSuiteSectionByQuestion(section, number)
      : null;
  }
  return null;
}

function getReadingSectionLetter(section) {
  const match = section?.title?.match(/Section ([ABC])/);
  return match ? match[1] : "";
}

function calculateReadingSuiteScore(practice, userAnswers) {
  const weights = { A: 35.5, B: 71, C: 142 };
  const sections = practice.sections.map((section) => {
    const letter = getReadingSectionLetter(section);
    const numbers = getQuestionNumbers(section);
    const correct = numbers.filter((num) => section.answers[num] === userAnswers[num]).length;
    const weight = weights[letter] || 0;
    const weightedScore = numbers.length ? (correct / numbers.length) * weight : 0;
    return {
      letter,
      title: `Section ${letter}`,
      correct,
      total: numbers.length,
      weight,
      weightedScore,
    };
  });
  return {
    rawCorrect: sections.reduce((sum, section) => sum + section.correct, 0),
    rawTotal: sections.reduce((sum, section) => sum + section.total, 0),
    weightedScore: sections.reduce((sum, section) => sum + section.weightedScore, 0),
    weightedTotal: sections.reduce((sum, section) => sum + section.weight, 0),
    sections,
  };
}

function calculateListeningScore(practice, userAnswers) {
  const sections = LISTENING_SCORE_RULES.map((rule) => {
    const numbers = Array.from({ length: rule.end - rule.start + 1 }, (_, index) => String(rule.start + index))
      .filter((num) => Object.prototype.hasOwnProperty.call(practice.answers || {}, num));
    const correct = numbers.filter((num) => practice.answers[num] === userAnswers[num]).length;
    return {
      ...rule,
      correct,
      total: numbers.length,
      weightedScore: numbers.length ? (correct / numbers.length) * rule.weight : 0,
    };
  });
  return {
    correct: sections.reduce((sum, section) => sum + section.correct, 0),
    total: sections.reduce((sum, section) => sum + section.total, 0),
    weightedScore: sections.reduce((sum, section) => sum + section.weightedScore, 0),
    weightedTotal: 248.5,
    sections,
  };
}

function calculateExamObjectiveScore(practice, userAnswers) {
  const listening = practice.sections.find((section) => section.type === "listening");
  const reading = practice.sections.find((section) => isReadingSuite(section));
  const listeningScore = listening ? calculateListeningScore(listening, userAnswers) : { weightedScore: 0, weightedTotal: 0, correct: 0, total: 0 };
  const readingScore = reading ? calculateReadingSuiteScore(reading, userAnswers) : { weightedScore: 0, weightedTotal: 0, rawCorrect: 0, rawTotal: 0 };
  return {
    listening: listeningScore,
    reading: readingScore,
    objectiveScore: listeningScore.weightedScore + readingScore.weightedScore,
    objectiveTotal: listeningScore.weightedTotal + readingScore.weightedTotal,
  };
}

function renderListeningBreakdown(score) {
  if (!score?.sections?.length) return "";
  return score.sections.map((section) => `
    <div>
      <strong>${escapeHtml(section.label)}</strong>
      <span>${section.correct}/${section.total} · ${section.weightedScore.toFixed(1)}/${section.weight.toFixed(1)}</span>
    </div>
  `).join("");
}

function scaleSubjectiveScore(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) return null;
  return Math.max(0, Math.min(106.5, (numeric / 15) * 106.5));
}

function getExamSubjectiveScores() {
  const grading = getPracticeState().examSubjectiveGrading || {};
  const writing = scaleSubjectiveScore(grading.writing?.score);
  const translation = scaleSubjectiveScore(grading.translation?.score);
  return {
    writing,
    translation,
    subjectiveScore: (writing || 0) + (translation || 0),
    gradedCount: [writing, translation].filter((value) => value !== null).length,
    raw: grading,
  };
}

function formatScaledScore(score) {
  return score === null || score === undefined ? "待批改" : score.toFixed(1);
}

function getCurrentTargetNumber() {
  const numbers = getVisibleQuestionNumbers();
  if (currentAnswerTarget && numbers.includes(currentAnswerTarget)) return currentAnswerTarget;
  const state = getPracticeState();
  const answers = state.userAnswers || {};
  const firstBlank = numbers.find((num) => !answers[num]);
  return firstBlank || numbers[0] || "";
}

function setCurrentAnswerTarget(number) {
  currentAnswerTarget = String(number);
  patchPracticeState({ currentAnswerTarget });
  highlightCurrentTarget();
  applyExcludedMarks();
}

function highlightCurrentTarget() {
  const target = getCurrentTargetNumber();
  document.querySelectorAll(".answer-item").forEach((item) => {
    item.classList.toggle("current-target", item.dataset.blank === target);
  });
  document.querySelectorAll(".current-target-note").forEach((node) => {
    node.textContent = target ? `当前作答：${target}` : "";
  });
}

function getAllPractices() {
  return appData.sets.flatMap((set) => set.items);
}

function getQuestionNumbers(practice) {
  if (isSubjectivePractice(practice)) {
    return [];
  }
  if (isExamSuite(practice)) {
    return Object.keys(practice.answers || {}).sort((a, b) => Number(a) - Number(b));
  }
  if (isReadingSuite(practice)) {
    return Object.keys(practice.answers).sort((a, b) => Number(a) - Number(b));
  }
  if (practice.type === "listening") {
    return Array.from({ length: 25 }, (_, index) => String(index + 1));
  }
  return Object.keys(practice.answers);
}

function getVisibleQuestionNumbers() {
  if (!isExamSuite(currentPractice)) return getQuestionNumbers(currentPractice);
  const section = getCurrentExamSection();
  return section ? getQuestionNumbers(section) : [];
}

function getQuestionPassageMap(practice) {
  const map = {};
  if (practice.type !== "multiple_choice") return map;
  practice.passages.forEach((passage, index) => {
    passage.questions.forEach((q) => {
      map[q.number] = index;
    });
  });
  return map;
}

function buildReadingSuiteSet(sets) {
  const readingItems = sets
    .flatMap((set) => set.items || [])
    .filter((item) => ["cloze", "matching", "multiple_choice"].includes(item.type));
  const groups = {};
  readingItems.forEach((item) => {
    const match = item.title.match(/^(.*) Section ([ABC])$/);
    if (!match) return;
    const [, baseTitle, sectionLetter] = match;
    groups[baseTitle] ||= {};
    groups[baseTitle][sectionLetter] = item;
  });
  const items = Object.entries(groups)
    .filter(([, group]) => group.A && group.B && group.C)
    .map(([baseTitle, group]) => {
      const sections = [group.A, group.B, group.C].map((section) => ({ ...section }));
      return {
        id: `suite-${group.A.id.replace(/-section-a$/, "")}`,
        title: `${baseTitle} 阅读套卷`,
        module: "阅读套卷",
        type: "reading_suite",
        recommended_minutes: sections.reduce((sum, section) => sum + (Number(section.recommended_minutes) || 0), 0) || 40,
        sections,
        answers: Object.assign({}, ...sections.map((section) => section.answers || {})),
        analysis: sections.flatMap((section) => (section.analysis || []).map((row) => ({ ...row, sectionTitle: section.title }))),
      };
    });
  if (!items.length) return null;
  return {
    id: "real-reading-suite",
    title: "阅读套卷",
    module: "Reading Suite",
    items,
  };
}

function withReadingSuites(sets) {
  const suiteSet = buildReadingSuiteSet(sets);
  const nextSets = suiteSet ? [suiteSet, ...sets] : sets;
  const examSet = buildExamSuiteSet(nextSets);
  return examSet ? [examSet, ...nextSets] : nextSets;
}

function suiteKeyFromTitle(title) {
  const match = title.match(/^(20\d{2}\.\d{2}).*第(\d)套/);
  return match ? `${match[1]}-${match[2]}` : "";
}

function suiteKeyFromExamId(id) {
  const match = String(id || "").match(/^exam-(20\d{2}\.\d{2})-(\d)$/);
  return match ? `${match[1]}-${match[2]}` : "";
}

function buildExamSuiteSet(sets) {
  const allItems = sets.flatMap((set) => set.items || []);
  const byKey = {};
  allItems.forEach((item) => {
    const key = suiteKeyFromTitle(item.title || "");
    if (!key) return;
    byKey[key] ||= {};
    if (item.type === "writing") byKey[key].writing = item;
    else if (item.type === "listening") byKey[key].listening = item;
    else if (item.type === "reading_suite") byKey[key].reading = item;
    else if (item.type === "translation") byKey[key].translation = item;
  });
  const items = Object.entries(byKey)
    .filter(([, group]) => group.writing && group.listening && group.reading && group.translation)
    .map(([key, group]) => ({
      id: `exam-${key}`,
      title: `${key.replace("-", " 第")}套 模拟考试全流程`,
      module: "模拟考试",
      type: "exam_suite",
      recommended_minutes: 130,
      sections: [
        { ...group.writing, examPart: "Part I Writing" },
        { ...group.listening, examPart: "Part II Listening Comprehension" },
        { ...group.reading, examPart: "Part III Reading Comprehension" },
        { ...group.translation, examPart: "Part IV Translation" },
      ],
      answers: {
        ...(group.listening.answers || {}),
        ...(group.reading.answers || {}),
      },
      analysis: [
        ...(group.listening.analysis || []).map((row) => ({ ...row, sectionTitle: "Part II Listening" })),
        ...(group.reading.analysis || []).map((row) => ({ ...row, sectionTitle: row.sectionTitle || "Part III Reading" })),
      ],
    }));
  if (!items.length) return null;
  return {
    id: "exam-suite",
    title: "模拟考试全流程",
    module: "Exam Suite",
    items,
  };
}

function renderSetList() {
  const progress = loadProgress();
  els.setList.innerHTML = appData.sets
    .map((set) => {
      const options = set.items
        .map((practice) => {
          const saved = progress[practice.id];
          const total = getQuestionNumbers(practice).length;
          const weighted = saved?.submitted ? getWeightedSummaryForPractice(practice, saved.userAnswers || {}) : null;
          const status = isSubjectivePractice(practice)
            ? (saved?.submitted ? "已提交" : "未完成")
            : (saved?.submitted
              ? (weighted ? `${weighted.label} ${weighted.score.toFixed(1)}/${weighted.total.toFixed(1)}` : `得分 ${saved.score}/${total}`)
              : "未完成");
          return `<option value="${practice.id}">${escapeHtml(practice.title)} · ${status}</option>`;
        })
        .join("");
      return `
        <div class="set-group">
          <label for="select-${escapeHtml(set.id)}">${escapeHtml(set.title)}</label>
          <select id="select-${escapeHtml(set.id)}" class="practice-select" data-set-id="${escapeHtml(set.id)}">
            <option value="">选择练习</option>
            ${options}
          </select>
        </div>
      `;
    })
    .join("");

  els.setList.querySelectorAll(".practice-select").forEach((select) => {
    select.addEventListener("change", () => {
      const practice = getAllPractices().find((item) => item.id === select.value);
      if (practice) selectPractice(practice);
    });
  });
  markActivePractice();
}

function markActivePractice() {
  els.setList.querySelectorAll(".practice-select").forEach((select) => {
    select.value = currentPractice && select.querySelector(`option[value="${currentPractice.id}"]`)
      ? currentPractice.id
      : "";
  });
}

function selectPractice(practice) {
  currentPractice = practice;
  document.body.classList.toggle("practice-listening", practice.type === "listening");
  document.body.classList.toggle("practice-multiple-choice", practice.type === "multiple_choice");
  document.body.classList.toggle("practice-reading-suite", isReadingSuite(practice));
  document.body.classList.toggle("practice-exam-suite", isExamSuite(practice));
  currentAnswerTarget = getPracticeState().currentAnswerTarget || null;
  currentExamPartIndex = isExamSuite(practice) ? getExamPartIndex() : 0;
  setTimerMinutes(practice.recommended_minutes || 8);
  stopTimer();
  renderTimer();
  els.emptyState.classList.add("hidden");
  els.practiceView.classList.remove("hidden");
  els.resultCard.classList.add("hidden");
  els.practiceTitle.textContent = practice.title;
  els.practiceMeta.textContent = `${practice.module} · 建议 ${practice.recommended_minutes} 分钟`;
  els.submitPractice.textContent = isSubjectivePractice(practice) ? "提交作答" : "交卷评分";
  els.contentPanelTitle.textContent = isSubjectivePractice(practice)
    ? "Prompt"
    : (practice.type === "listening" ? "Questions" : (isReadingSuite(practice) ? "Reading Suite" : (isExamSuite(practice) ? "Exam" : "Passage")));
  renderPassage(practice);
  renderSourceList(practice);
  renderAnswerSheet(practice);
  restoreAnswers();
  bindOptionInteractions();
  applyExcludedMarks();
  highlightCurrentTarget();
  markActivePractice();
}

function renderPassage(practice) {
  if (isSubjectivePractice(practice)) {
    els.passage.innerHTML = `
      <section class="subjective-prompt">
        ${renderPlainText(practice.prompt || "")}
      </section>
    `;
    return;
  }

  if (practice.type === "listening") {
    const questionsHtml = practice.questions?.length
      ? renderListeningQuestions(practice)
      : renderPlainText(practice.question_text || "");
    els.passage.innerHTML = `
      <div class="listening-layout">
        <section class="listening-player">
          <h4>${escapeHtml(practice.title)}</h4>
          ${renderAudioPlayer(practice)}
          <p>${escapeHtml(practice.note || "")}</p>
        </section>
        <section class="listening-text">
          <h4>Questions</h4>
          ${questionsHtml}
        </section>
        <details class="transcript-box">
          <summary>听力原文 / 解析 OCR</summary>
          ${renderPlainText(practice.transcript_text || "暂无解析 OCR。")}
        </details>
      </div>
    `;
    return;
  }

  if (isExamSuite(practice)) {
    els.passage.innerHTML = renderExamCurrentPart(practice);
    bindExamNavigation();
    return;
  }

  if (isReadingSuite(practice)) {
    els.passage.innerHTML = practice.sections.map((section) => renderSuiteSection(section)).join("");
    return;
  }

  if (practice.type === "multiple_choice") {
    els.passage.innerHTML = `<div class="section-c-flow">${practice.passages
      .map((passage, index) => {
        const paragraphs = passage.passage
          .split(/\n+/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => `<p>${formatDirectionText(p)}</p>`)
          .join("");
        const questions = passage.questions
          .map((q) => `
            <div class="mc-question section-c-question" data-question="${q.number}">
              ${numberHeading(q.number)}
              <p>${escapeHtml(q.stem)}</p>
              <div class="option-list">
                ${sortedOptionEntries(q.options).map(([letter, text]) => optionLine(q.number, letter, text)).join("")}
              </div>
            </div>
          `)
          .join("");
        const sheet = `<div class="inline-answer-sheet" data-passage-index="${index}"></div>`;
        return `<section class="section-c-passage"><h4>${escapeHtml(passage.label)}</h4>${paragraphs}<div class="question-block section-c-questions">${questions}</div>${sheet}</section>`;
      })
      .join("")}</div>`;
    return;
  }

  if (practice.type === "matching") {
    const title = practice.passage_title ? `<h4>${escapeHtml(practice.passage_title)}</h4>` : "";
    const paragraphs = practice.paragraphs
      .map((p) => `
        <div class="matching-paragraph" data-option="${escapeHtml(p.letter)}">
          <div class="paragraph-letter">${optionToken(p.letter)}</div>
          <p>${escapeHtml(p.text)}</p>
        </div>
      `)
      .join("");
    els.passage.innerHTML = title + paragraphs;
    return;
  }

  let nextClozeBlank = 26;
  const resolveClozeBlankNumber = (number) => {
    if (number) {
      nextClozeBlank = Math.max(nextClozeBlank, Number(number) + 1);
      return number;
    }
    return String(nextClozeBlank++);
  };
  const paragraphs = practice.passage
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const withBlanks = renderClozeText(p, resolveClozeBlankNumber);
      return `<p>${withBlanks}</p>`;
    });
  els.passage.innerHTML = paragraphs.join("");
}

function renderExamCurrentPart(practice) {
  const index = getExamPartIndex();
  const total = practice.sections.length;
  const section = practice.sections[index];
  if (!section) return "";
  const isLast = index === total - 1;
  return `
    <nav class="exam-flow-nav" aria-label="Exam parts">
      ${practice.sections.map((item, itemIndex) => `
        <button class="exam-part-tab${itemIndex === index ? " active" : ""}" type="button" data-exam-part="${itemIndex}">
          <span>${escapeHtml(item.examPart || item.module || `Part ${itemIndex + 1}`)}</span>
        </button>
      `).join("")}
    </nav>
    <div class="exam-step-tools">
      <button class="secondary" type="button" data-exam-nav="prev" ${index === 0 ? "disabled" : ""}>上一部分</button>
      <span>当前：${escapeHtml(section.examPart || section.title)} · ${index + 1}/${total}</span>
      <button type="button" data-exam-nav="${isLast ? "submit" : "next"}">${isLast ? "交卷评分" : "下一部分"}</button>
    </div>
    <div class="exam-import-tools">
      <button class="secondary" type="button" data-import-suite-records>导入本套已有记录</button>
      <span id="examImportStatus">${escapeHtml(getExamImportSummary(practice))}</span>
    </div>
    ${renderExamSection(section)}
  `;
}

function refreshCurrentPracticeView() {
  if (!currentPractice) return;
  renderPassage(currentPractice);
  renderSourceList(currentPractice);
  renderAnswerSheet(currentPractice);
  restoreAnswers();
  bindOptionInteractions();
  applyExcludedMarks();
  highlightCurrentTarget();
  markActivePractice();
}

function setExamPartIndex(index) {
  if (!isExamSuite(currentPractice)) return;
  saveCurrentAnswers();
  currentExamPartIndex = Math.min(Math.max(0, Number(index) || 0), currentPractice.sections.length - 1);
  patchPracticeState({ currentExamPartIndex });
  refreshCurrentPracticeView();
}

function bindExamNavigation() {
  if (!isExamSuite(currentPractice)) return;
  document.querySelectorAll("[data-exam-part]").forEach((button) => {
    button.addEventListener("click", () => setExamPartIndex(button.dataset.examPart));
  });
  document.querySelectorAll("[data-exam-nav]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.examNav;
      if (action === "submit") {
        submitPractice();
        return;
      }
      const index = getExamPartIndex();
      setExamPartIndex(action === "prev" ? index - 1 : index + 1);
    });
  });
  document.querySelector("[data-import-suite-records]")?.addEventListener("click", importCurrentExamRecords);
}

function getExamImportSummary(practice) {
  const key = suiteKeyFromExamId(practice?.id);
  if (!key) return "仅导入同年月同套号的已有练习记录。";
  const existingStatus = loadProgress()[practice.id]?.lastImportStatus;
  if (existingStatus && !looksCorruptText(existingStatus)) return existingStatus;
  const progress = loadProgress();
  const available = getImportSourcesForExam(key, progress)
    .filter((source) => source.available)
    .map((source) => source.label);
  return available.length
    ? `可导入：${available.join("、")}`
    : "暂无可导入记录。";
}

function looksCorruptText(text) {
  const value = String(text || "");
  return /\?{2,}/.test(value) || /�/.test(value) || /[ÃÂ]{2,}/.test(value);
}

function getImportSourcesForExam(key, progress = loadProgress()) {
  const [date, setNo] = key.split("-");
  const sourceIds = {
    listening: `listening-${date}-${setNo}`,
    reading: `suite-real-${date}-${setNo}`,
    writing: `real-${date}-${setNo}-writing`,
    translation: `real-${date}-${setNo}-translation`,
  };
  return [
    { type: "listening", label: "听力", id: sourceIds.listening, state: progress[sourceIds.listening], available: hasAnyAnswer(progress[sourceIds.listening]?.userAnswers) },
    { type: "reading", label: "阅读", id: sourceIds.reading, state: progress[sourceIds.reading], available: hasAnyAnswer(progress[sourceIds.reading]?.userAnswers) },
    { type: "writing", label: "作文", id: sourceIds.writing, state: progress[sourceIds.writing], available: Boolean(progress[sourceIds.writing]?.subjectiveResponse) },
    { type: "translation", label: "翻译", id: sourceIds.translation, state: progress[sourceIds.translation], available: Boolean(progress[sourceIds.translation]?.subjectiveResponse) },
  ];
}

function hasAnyAnswer(answers) {
  return Boolean(answers && Object.values(answers).some(Boolean));
}

function importCurrentExamRecords() {
  if (!isExamSuite(currentPractice)) return;
  const key = suiteKeyFromExamId(currentPractice.id);
  const status = document.getElementById("examImportStatus");
  if (!key) return;
  saveCurrentAnswers();
  const progress = loadProgress();
  const examState = progress[currentPractice.id] || {};
  const imported = [];
  const userAnswers = { ...(examState.userAnswers || {}) };
  const examResponses = { ...(examState.examResponses || {}) };

  getImportSourcesForExam(key, progress).forEach((source) => {
    if (!source.available) return;
    if (source.type === "listening") {
      Object.entries(source.state.userAnswers || {}).forEach(([num, value]) => {
        if (Number(num) >= 1 && Number(num) <= 25 && value) userAnswers[num] = value;
      });
      imported.push(source.label);
    } else if (source.type === "reading") {
      Object.entries(source.state.userAnswers || {}).forEach(([num, value]) => {
        if (Number(num) >= 26 && Number(num) <= 55 && value) userAnswers[num] = value;
      });
      imported.push(source.label);
    } else if (source.type === "writing") {
      examResponses.writing = source.state.subjectiveResponse || "";
      imported.push(source.label);
    } else if (source.type === "translation") {
      examResponses.translation = source.state.subjectiveResponse || "";
      imported.push(source.label);
    }
  });

  if (!imported.length) {
    if (status) status.textContent = "暂无可导入记录。";
    return;
  }

  progress[currentPractice.id] = {
    ...examState,
    userAnswers,
    examResponses,
    lastImportStatus: `已导入：${imported.join("、")}。`,
    importedFrom: {
      ...(examState.importedFrom || {}),
      [new Date().toISOString()]: imported,
    },
    updatedAt: new Date().toISOString(),
  };
  saveProgress(progress);
  if (status) status.textContent = progress[currentPractice.id].lastImportStatus;
  refreshCurrentPracticeView();
  renderSetList();
}

function renderSuiteSection(section) {
  if (section.type === "cloze") {
    let nextClozeBlank = 26;
    const resolveClozeBlankNumber = (number) => {
      if (number) {
        nextClozeBlank = Math.max(nextClozeBlank, Number(number) + 1);
        return number;
      }
      return String(nextClozeBlank++);
    };
    const passage = section.passage
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${renderClozeText(p, resolveClozeBlankNumber)}</p>`)
      .join("");
    const wordBank = `
      <div class="suite-source">
        <h5>Word Bank</h5>
        <ol class="word-bank suite-word-bank">
          ${(section.word_bank || []).map((item) => `<li><strong>${item.letter})</strong> ${escapeHtml(item.word)}</li>`).join("")}
        </ol>
      </div>
    `;
    const sheet = `<div class="inline-answer-sheet suite-answer-sheet" data-suite-section="${escapeHtml(section.id)}"><h5>Answer Sheet</h5>${buildAnswerSheetHtml(section, getQuestionNumbers(section))}</div>`;
    return `<section class="suite-section suite-section-a"><h4>${escapeHtml(section.title)}</h4>${passage}${wordBank}${sheet}</section>`;
  }

  if (section.type === "matching") {
    const title = section.passage_title ? `<h5>${escapeHtml(section.passage_title)}</h5>` : "";
    const paragraphs = section.paragraphs
      .map((p) => `
        <div class="matching-paragraph" data-option="${escapeHtml(p.letter)}">
          <div class="paragraph-letter">${optionToken(p.letter)}</div>
          <p>${escapeHtml(p.text)}</p>
        </div>
      `)
      .join("");
    const statements = `
      <div class="suite-source">
        <h5>Statements</h5>
        <div class="statement-list suite-statement-list statement-card-list">
          <div class="current-target-note"></div>
          ${section.statements.map((item) => `<div class="statement-item">${numberHeading(item.number)}<span>${escapeHtml(item.text)}</span></div>`).join("")}
        </div>
      </div>
    `;
    const sheet = `<div class="inline-answer-sheet suite-answer-sheet" data-suite-section="${escapeHtml(section.id)}"><h5>Answer Sheet</h5>${buildAnswerSheetHtml(section, getQuestionNumbers(section))}</div>`;
    return `<section class="suite-section suite-section-b"><h4>${escapeHtml(section.title)}</h4>${title}${paragraphs}${statements}${sheet}</section>`;
  }

  if (section.type === "multiple_choice") {
    const passages = section.passages
      .map((passage, index) => {
        const paragraphs = passage.passage
          .split(/\n+/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => `<p>${formatDirectionText(p)}</p>`)
          .join("");
        const questions = passage.questions
          .map((q) => `
            <div class="mc-question section-c-question" data-question="${q.number}">
              ${numberHeading(q.number)}
              <p>${escapeHtml(q.stem)}</p>
              <div class="option-list">
                ${sortedOptionEntries(q.options).map(([letter, text]) => optionLine(q.number, letter, text)).join("")}
              </div>
            </div>
          `)
          .join("");
        const sheet = `<div class="inline-answer-sheet suite-answer-sheet" data-suite-passage="${escapeHtml(section.id)}-${index}"><h5>Answer Sheet</h5>${buildAnswerSheetHtml(section, passage.questions.map((q) => q.number))}</div>`;
        return `<section class="section-c-passage"><h5>${escapeHtml(passage.label)}</h5>${paragraphs}<div class="question-block section-c-questions">${questions}</div>${sheet}</section>`;
      })
      .join("");
    return `<section class="suite-section suite-section-c"><h4>${escapeHtml(section.title)}</h4><div class="section-c-flow">${passages}</div></section>`;
  }

  return "";
}

function renderExamSection(section) {
  if (section.type === "writing" || section.type === "translation") {
    const fieldId = `exam-response-${escapeHtml(section.type)}`;
    return `
      <section class="exam-section exam-section-${escapeHtml(section.type)}">
        <h4>${escapeHtml(section.examPart || section.title)}</h4>
        <div class="subjective-prompt">${renderPlainText(section.prompt || "")}</div>
        <div class="subjective-answer">
          <label for="${fieldId}">${section.type === "translation" ? "Translation" : "Writing"}</label>
          <textarea id="${fieldId}" data-exam-response="${escapeHtml(section.type)}" spellcheck="false" placeholder="${escapeHtml(section.placeholder || "")}"></textarea>
        </div>
      </section>
    `;
  }
  if (section.type === "listening") {
    const questionsHtml = renderListeningQuestions(section);
    return `
      <section class="exam-section exam-section-listening">
        <h4>${escapeHtml(section.examPart || section.title)}</h4>
        <div class="listening-layout">
          <section class="listening-player">
            <h5>${escapeHtml(section.title)}</h5>
            ${renderAudioPlayer(section)}
            <p>${escapeHtml(section.note || "")}</p>
          </section>
          <section class="listening-text">
            <h5>Questions</h5>
            ${questionsHtml}
          </section>
          <details class="transcript-box">
            <summary>听力原文 / 解析 OCR</summary>
            ${renderPlainText(section.transcript_text || "暂无解析 OCR。")}
          </details>
        </div>
        <div class="inline-answer-sheet exam-answer-sheet"><h5>Answer Sheet</h5>${buildAnswerSheetHtml(section, getQuestionNumbers(section))}</div>
      </section>
    `;
  }
  if (isReadingSuite(section)) {
    return `
      <section class="exam-section exam-section-reading">
        <h4>${escapeHtml(section.examPart || section.title)}</h4>
        ${section.sections.map((readingSection) => renderSuiteSection(readingSection)).join("")}
      </section>
    `;
  }
  return "";
}

function renderAudioPlayer(item) {
  const file = escapeHtml(item.audio_file || "音频文件");
  const audioUrl = item.audio_url || "";
  const isStaticAudio = audioUrl.startsWith("audio/");
  if (!HAS_LOCAL_SERVER && !isStaticAudio) {
    return `
      <p>${file}</p>
      <p class="static-note">GitHub Pages 静态版不托管本地 MP3，请在本地服务模式播放音频。</p>
    `;
  }
  return `
    <audio controls preload="metadata" src="${escapeHtml(audioUrl)}"></audio>
    <p>${file}</p>
  `;
}

function renderListeningQuestions(practice) {
  return getListeningGroups(practice)
    .map((group) => `
      <section class="listening-section">
        <h5>${escapeHtml(group.section)}</h5>
        <div class="listening-group">
          <div class="listening-group-title">
            <strong>${escapeHtml(group.label)}</strong>
            <span>${escapeHtml(group.kind)} · 共用上方整套音频${group.questions.some(hasPlaceholderOptions) ? " · 有选项需核对 OCR" : ""}</span>
          </div>
          ${group.questions.map((q) => `
            <div class="mc-question listening-question${hasPlaceholderOptions(q) ? " needs-ocr-check" : ""}" data-question="${q.number}">
              ${numberHeading(q.number)}
              ${q.stem ? `<p>${escapeHtml(q.stem)}</p>` : ""}
              <div class="option-list">
                ${sortedOptionEntries(q.options).map(([letter, text]) => optionLine(q.number, letter, text)).join("")}
              </div>
              ${hasPlaceholderOptions(q) ? `<p class="ocr-fallback">该题部分选项 OCR 未能稳定结构化，请点开下方“听力原文 / 解析 OCR”核对。</p>` : ""}
            </div>
          `).join("")}
        </div>
      </section>
    `)
    .join("");
}

function hasPlaceholderOptions(question) {
  return Object.values(question.options || {}).some((value) => /^Option [A-D] \(see OCR\)/.test(value));
}

function getListeningGroups(practice) {
  const groupDefs = [
    { start: 1, end: 4, section: "Section A", kind: "Conversation One" },
    { start: 5, end: 8, section: "Section A", kind: "Conversation Two" },
    { start: 9, end: 11, section: "Section B", kind: "Passage One" },
    { start: 12, end: 15, section: "Section B", kind: "Passage Two" },
    { start: 16, end: 18, section: "Section C", kind: "Recording One" },
    { start: 19, end: 21, section: "Section C", kind: "Recording Two" },
    { start: 22, end: 25, section: "Section C", kind: "Recording Three" },
  ];
  const byNumber = Object.fromEntries((practice.questions || []).map((question) => [question.number, question]));
  return groupDefs
    .map((group) => ({
      ...group,
      label: `Questions ${group.start} to ${group.end}`,
      questions: Array.from({ length: group.end - group.start + 1 }, (_, index) => byNumber[String(group.start + index)]).filter(Boolean),
    }))
    .filter((group) => group.questions.length);
}

function renderPlainText(text) {
  return String(text)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const heading = /^#+\s+/.test(line);
      const content = line.replace(/^#+\s+/, "");
      return heading ? `<h5>${formatDirectionText(content)}</h5>` : `<p>${formatDirectionText(content)}</p>`;
    })
    .join("");
}

function renderSourceList(practice) {
  if (isSubjectivePractice(practice)) {
    els.sourcePanelTitle.textContent = "Reference";
    els.sourceList.className = "statement-list subjective-reference-note";
    els.sourceList.innerHTML = `
      <li><strong>Mode</strong> ${escapeHtml(practice.module)}</li>
      <li><strong>Time</strong> ${escapeHtml(practice.recommended_minutes)} minutes</li>
      <li>提交后显示参考答案、范文/译文与 OCR 点评；本地服务模式下可调用 LLM 批改。</li>
    `;
    return;
  }

  if (isExamSuite(practice)) {
    els.sourcePanelTitle.textContent = "Exam Flow";
    els.sourceList.className = "statement-list";
    const activeIndex = getExamPartIndex();
    els.sourceList.innerHTML = practice.sections
      .map((section, index) => `<li class="${index === activeIndex ? "active-flow-item" : ""}"><strong>${escapeHtml(section.examPart || section.module)}</strong> ${escapeHtml(section.title)}</li>`)
      .join("");
    return;
  }

  if (practice.type === "listening") {
    els.sourcePanelTitle.textContent = "Listening";
    els.sourceList.className = "statement-list";
    els.sourceList.innerHTML = `
      <li><strong>Audio</strong> ${escapeHtml(practice.audio_file || "")}</li>
      <li><strong>Questions</strong> 1-25</li>
      <li><strong>Status</strong> ${escapeHtml(practice.note || "")}</li>
    `;
    return;
  }

  if (isReadingSuite(practice)) {
    els.sourcePanelTitle.textContent = "Reading Suite";
    els.sourceList.className = "statement-list";
    els.sourceList.innerHTML = practice.sections
      .map((section) => `<li><strong>${escapeHtml(section.title.replace(/^.* Section /, "Section "))}</strong> ${getQuestionNumbers(section).join(", ")}</li>`)
      .join("");
    return;
  }

  if (practice.type === "multiple_choice") {
    els.sourcePanelTitle.textContent = "Question Map";
    els.sourceList.className = "statement-list";
    els.sourceList.innerHTML = practice.passages
      .map((passage) => `<li><strong>${escapeHtml(passage.label)}</strong> ${passage.questions.map((q) => q.number).join(", ")}</li>`)
      .join("");
    return;
  }

  if (practice.type === "matching") {
    els.sourcePanelTitle.textContent = "Statements";
    els.sourceList.className = "statement-list statement-card-list";
    els.sourceList.innerHTML = `<li class="current-target-note"></li>` + practice.statements
      .map((item) => `<li class="statement-item">${numberHeading(item.number)}<span>${escapeHtml(item.text)}</span></li>`)
      .join("");
    return;
  }

  els.sourcePanelTitle.textContent = "Word Bank";
  els.sourceList.className = "word-bank";
  els.sourceList.innerHTML = practice.word_bank
    .map((item) => `<li><strong>${item.letter})</strong> ${escapeHtml(item.word)}</li>`)
    .join("");
}

function getAnswerOptions(practice) {
  if (isExamSuite(practice)) {
    return "ABCD".split("").map((letter) => ({ letter, word: `Option ${letter}` }));
  }
  if (isReadingSuite(practice)) {
    return "ABCD".split("").map((letter) => ({ letter, word: `Option ${letter}` }));
  }
  if (practice.type === "listening") {
    return "ABCD".split("").map((letter) => ({ letter, word: `Option ${letter}` }));
  }
  if (practice.type === "cloze") {
    return practice.word_bank || [];
  }
  if (practice.type === "matching") {
    return practice.paragraphs.map((item) => ({ letter: item.letter, word: `Paragraph ${item.letter}` }));
  }
  if (practice.type === "multiple_choice") {
    return "ABCD".split("").map((letter) => ({ letter, word: `Option ${letter}` }));
  }
  return practice.word_bank;
}

function renderAnswerSheet(practice) {
  if (isSubjectivePractice(practice)) {
    els.answerCard.classList.remove("hidden");
    els.answerSheet.innerHTML = buildSubjectiveAnswerHtml(practice);
    bindSubjectiveAnswer();
    return;
  }

  if (isExamSuite(practice)) {
    els.answerCard.classList.add("hidden");
    els.answerSheet.innerHTML = "";
    bindAnswerControls({});
    bindExamResponses();
    bindOptionInteractions();
    return;
  }

  if (isReadingSuite(practice)) {
    els.answerCard.classList.add("hidden");
    els.answerSheet.innerHTML = "";
    bindAnswerControls({});
    bindOptionInteractions();
    return;
  }

  const sheetHtml = buildAnswerSheetHtml(practice, getQuestionNumbers(practice));
  if (practice.type === "multiple_choice") {
    els.answerCard.classList.add("hidden");
    els.answerSheet.innerHTML = "";
    const passageMap = getQuestionPassageMap(practice);
    practice.passages.forEach((passage, index) => {
      const target = els.passage.querySelector(`.inline-answer-sheet[data-passage-index="${index}"]`);
      if (target) {
        const nums = passage.questions.map((q) => q.number);
        target.innerHTML = `<h5>Answer Sheet</h5>${buildAnswerSheetHtml(practice, nums)}`;
      }
    });
    bindAnswerControls(passageMap);
    bindOptionInteractions();
    return;
  }

  els.answerCard.classList.remove("hidden");
  els.answerSheet.innerHTML = sheetHtml;
  bindAnswerControls({});
  bindOptionInteractions();
}

function buildSubjectiveAnswerHtml(practice) {
  return `
    <div class="subjective-answer">
      <label for="subjectiveResponse">${escapeHtml(practice.response_label || "Your Response")}</label>
      <textarea id="subjectiveResponse" spellcheck="false" placeholder="${escapeHtml(practice.placeholder || "")}"></textarea>
      <div class="subjective-tools">
        <span id="subjectiveWordCount">0 words</span>
        <span>自动保存到本地浏览器</span>
      </div>
    </div>
  `;
}

function bindSubjectiveAnswer() {
  const textarea = document.getElementById("subjectiveResponse");
  if (!textarea) return;
  textarea.addEventListener("input", () => {
    patchPracticeState({ subjectiveResponse: textarea.value });
    updateSubjectiveWordCount();
  });
  const state = getPracticeState();
  textarea.value = state.subjectiveResponse || "";
  updateSubjectiveWordCount();
}

function bindExamResponses() {
  if (!isExamSuite(currentPractice)) return;
  const state = getPracticeState();
  const responses = state.examResponses || {};
  document.querySelectorAll("[data-exam-response]").forEach((textarea) => {
    const key = textarea.dataset.examResponse;
    textarea.value = responses[key] || "";
    textarea.addEventListener("input", () => {
      const nextResponses = { ...(getPracticeState().examResponses || {}) };
      nextResponses[key] = textarea.value;
      patchPracticeState({ examResponses: nextResponses });
    });
  });
}

function buildAnswerSheetHtml(practice, numbers) {
  return `
    <div class="answer-sheet answer-sheet-${escapeHtml(practice.type)}">
      ${numbers.map((num) => `
        <div class="answer-item" data-blank="${num}">
          <div class="answer-line">
            <label>${num}</label>
          </div>
          <select>${buildAnswerOptionsHtml(practice, num)}</select>
        </div>
      `).join("")}
    </div>
  `;
}

function buildAnswerOptionsHtml(practice, number = "") {
  const answerOptions = getAnswerOptionsForNumber(practice, number);
  return ['<option value="">选择</option>'].concat(
    answerOptions.map((item) => `<option value="${item.letter}">${item.letter}) ${escapeHtml(item.word)}</option>`)
  ).join("");
}

function getAnswerOptionsForNumber(practice, number = "") {
  if (isExamSuite(practice)) {
    const section = getExamSectionByQuestion(practice, number);
    if (section) return getAnswerOptionsForNumber(section, number);
    return "ABCD".split("").map((letter) => ({ letter, word: `Option ${letter}` }));
  }
  if (isReadingSuite(practice)) {
    const section = getSuiteSectionByQuestion(practice, number);
    if (section) return getAnswerOptionsForNumber(section, number);
  }
  return getAnswerOptions(practice);
}

function bindAnswerControls() {
  document.querySelectorAll(".answer-item select").forEach((select) => {
    select.addEventListener("change", () => {
      saveCurrentAnswers();
      applyExcludedMarks();
      highlightCurrentTarget();
    });
  });
  document.querySelectorAll(".answer-item").forEach((item) => {
    item.addEventListener("click", () => setCurrentAnswerTarget(item.dataset.blank));
  });
}

function getAnswerItems() {
  return Array.from(document.querySelectorAll(".answer-item"));
}

function saveCurrentAnswers() {
  if (isSubjectivePractice(currentPractice)) {
    const textarea = document.getElementById("subjectiveResponse");
    patchPracticeState({ subjectiveResponse: textarea?.value || "" });
    return;
  }
  if (isExamSuite(currentPractice)) {
    const responses = { ...(getPracticeState().examResponses || {}) };
    document.querySelectorAll("[data-exam-response]").forEach((textarea) => {
      responses[textarea.dataset.examResponse] = textarea.value;
    });
    const userAnswers = {
      ...(getPracticeState().userAnswers || {}),
      ...collectVisibleAnswers(),
    };
    patchPracticeState({ userAnswers, examResponses: responses });
    return;
  }
  patchPracticeState({ userAnswers: collectVisibleAnswers() });
}

function restoreAnswers() {
  if (isSubjectivePractice(currentPractice)) {
    const textarea = document.getElementById("subjectiveResponse");
    if (textarea) {
      textarea.value = getPracticeState().subjectiveResponse || "";
      updateSubjectiveWordCount();
    }
    return;
  }
  const state = getPracticeState();
  if (isExamSuite(currentPractice)) {
    const responses = state.examResponses || {};
    document.querySelectorAll("[data-exam-response]").forEach((textarea) => {
      textarea.value = responses[textarea.dataset.examResponse] || "";
    });
  }
  if (!state.userAnswers) return;
  getAnswerItems().forEach((item) => {
    const value = state.userAnswers[item.dataset.blank] || "";
    item.querySelector("select").value = value;
  });
}

function updateSubjectiveWordCount() {
  const textarea = document.getElementById("subjectiveResponse");
  const counter = document.getElementById("subjectiveWordCount");
  if (!textarea || !counter) return;
  const words = textarea.value.trim().match(/[A-Za-z]+(?:[-'][A-Za-z]+)?|\d+/g) || [];
  counter.textContent = `${words.length} words`;
}

function chooseOption(question, letter) {
  const target = question || getCurrentTargetNumber();
  if (!target) return;
  const item = document.querySelector(`.answer-item[data-blank="${target}"]`);
  if (!item) return;
  item.querySelector("select").value = letter;
  saveCurrentAnswers();
  setCurrentAnswerTarget(nextAnswerTarget(target));
  applyExcludedMarks();
  highlightSelectedOptions();
}

function nextAnswerTarget(current) {
  const numbers = getVisibleQuestionNumbers();
  const index = numbers.indexOf(String(current));
  if (index < 0) return getCurrentTargetNumber();
  return numbers[index + 1] || String(current);
}

function toggleExcluded(blank, letter) {
  if (!blank || !letter) return;
  const state = getPracticeState();
  const excluded = { ...(state.excluded || {}) };
  const current = new Set(excluded[blank] || []);
  if (current.has(letter)) current.delete(letter);
  else current.add(letter);
  excluded[blank] = Array.from(current);
  patchPracticeState({ excluded });
  applyExcludedMarks();
}

function bindOptionInteractions() {
  highlightSelectedOptions();
}

function getOptionInteractionTarget(event) {
  const token = event.target.closest?.(".option-token");
  if (token && els.practiceView.contains(token)) return token;
  const row = event.target.closest?.(".option-line, .matching-paragraph");
  if (row && els.practiceView.contains(row)) return row;
  return null;
}

function activateOptionTarget(target, mode) {
  if (!currentPractice || !target?.dataset?.option) return;
  const question = target.dataset.question || getCurrentTargetNumber();
  if (mode === "exclude") toggleExcluded(question, target.dataset.option);
  else chooseOption(question, target.dataset.option);
}

function applyExcludedMarks() {
  const excluded = getPracticeState().excluded || {};
  document.querySelectorAll(".option-token").forEach((node) => node.classList.remove("excluded-option"));
  if (getMatchingSectionForQuestion(currentPractice, getCurrentTargetNumber())) {
    Object.values(excluded).forEach((letters) => {
      (letters || []).forEach((letter) => {
        document.querySelectorAll(`.option-token:not([data-question])[data-option="${letter}"]`).forEach((node) => {
          node.classList.add("excluded-option");
        });
      });
    });
    highlightSelectedOptions();
    return;
  }
  Object.entries(excluded).forEach(([blank, letters]) => {
    letters.forEach((letter) => {
      const scoped = document.querySelectorAll(`.option-token[data-question="${blank}"][data-option="${letter}"]`);
      scoped.forEach((node) => {
        node.classList.add("excluded-option");
      });
    });
  });
  highlightSelectedOptions();
}

function highlightSelectedOptions() {
  const state = getPracticeState();
  const answers = state.userAnswers || {};
  document.querySelectorAll(".option-token").forEach((node) => node.classList.remove("selected-option"));
  if (getMatchingSectionForQuestion(currentPractice, getCurrentTargetNumber())) {
    const target = getCurrentTargetNumber();
    const letter = answers[target];
    if (letter) {
      document.querySelectorAll(`.option-token:not([data-question])[data-option="${letter}"]`).forEach((node) => {
        node.classList.add("selected-option");
      });
    }
    return;
  }
  Object.entries(answers).forEach(([blank, letter]) => {
    if (!letter) return;
    const scoped = document.querySelectorAll(`.option-token[data-question="${blank}"][data-option="${letter}"]`);
    scoped.forEach((node) => node.classList.add("selected-option"));
  });
}

function submitPractice() {
  if (!currentPractice) return;
  if (isSubjectivePractice(currentPractice)) {
    const response = document.getElementById("subjectiveResponse")?.value || "";
    patchPracticeState({ submitted: true, subjectiveResponse: response });
    appendHistoryRecord({
      practiceId: currentPractice.id,
      title: currentPractice.title,
      module: currentPractice.module,
      type: currentPractice.type,
      score: null,
      total: null,
      subjectiveResponse: response,
    });
    renderSetList();
    markActivePractice();
    renderSubjectiveAnalysis(response);
    return;
  }

  let score = 0;
  saveCurrentAnswers();
  const userAnswers = collectAllAnswersForCurrentPractice();
  getQuestionNumbers(currentPractice).forEach((blank) => {
    const value = userAnswers[blank] || "";
    const correct = currentPractice.answers[blank] === value;
    const item = document.querySelector(`.answer-item[data-blank="${blank}"]`);
    if (item) {
      item.classList.toggle("correct", correct);
      item.classList.toggle("wrong", Boolean(value) && !correct);
    }
    if (correct) score += 1;
  });

  const statePatch = { submitted: true, score, userAnswers };
  if (isExamSuite(currentPractice)) {
    const responses = { ...(getPracticeState().examResponses || {}) };
    document.querySelectorAll("[data-exam-response]").forEach((textarea) => {
      responses[textarea.dataset.examResponse] = textarea.value;
    });
    statePatch.examResponses = responses;
  }
  statePatch.scoreVersion = SCORE_VERSION;
  patchPracticeState(statePatch);
  appendHistoryRecord(buildHistoryRecord(currentPractice, score, userAnswers, statePatch.examResponses));
  renderSetList();
  markActivePractice();
  renderAnalysis(score, userAnswers);
}

function buildHistoryRecord(practice, score, userAnswers, examResponses = null) {
  const summary = getObjectiveSummary(practice, userAnswers);
  const record = {
    practiceId: practice.id,
    title: practice.title,
    module: practice.module,
    type: practice.type,
    score,
    total: getQuestionNumbers(practice).length,
    correct: summary.correct,
    wrong: summary.wrong,
    percent: summary.percent,
    userAnswers,
    scoreVersion: SCORE_VERSION,
  };
  if (isReadingSuite(practice)) {
    const weighted = calculateReadingSuiteScore(practice, userAnswers);
    record.weightedScore = Number(weighted.weightedScore.toFixed(1));
    record.weightedTotal = weighted.weightedTotal;
  } else if (practice.type === "listening") {
    const weighted = calculateListeningScore(practice, userAnswers);
    record.weightedScore = Number(weighted.weightedScore.toFixed(1));
    record.weightedTotal = weighted.weightedTotal;
  } else if (isExamSuite(practice)) {
    const weighted = calculateExamObjectiveScore(practice, userAnswers);
    record.weightedScore = Number(weighted.objectiveScore.toFixed(1));
    record.weightedTotal = weighted.objectiveTotal;
    record.examResponses = examResponses || {};
    const subjective = getExamSubjectiveScores();
    if (subjective.gradedCount) {
      record.subjectiveScore = Number(subjective.subjectiveScore.toFixed(1));
      record.estimatedTotalScore = Number((weighted.objectiveScore + subjective.subjectiveScore).toFixed(1));
      record.estimatedTotal = 710;
    }
  }
  return record;
}

function getWeightedSummaryForPractice(practice, userAnswers) {
  if (isExamSuite(practice)) {
    const weighted = calculateExamObjectiveScore(practice, userAnswers);
    return {
      label: "估分",
      score: weighted.objectiveScore,
      total: weighted.objectiveTotal,
    };
  }
  if (isReadingSuite(practice)) {
    const weighted = calculateReadingSuiteScore(practice, userAnswers);
    return {
      label: "估分",
      score: weighted.weightedScore,
      total: weighted.weightedTotal,
    };
  }
  if (practice.type === "listening") {
    const weighted = calculateListeningScore(practice, userAnswers);
    return {
      label: "估分",
      score: weighted.weightedScore,
      total: weighted.weightedTotal,
    };
  }
  return null;
}

function renderSubjectiveAnalysis(response) {
  els.resultCard.classList.remove("hidden");
  const savedGrading = getPracticeState().llmGrading;
  const reference = getSafeSubjectiveReference(currentPractice);
  const analysis = getSafeSubjectiveAnalysis(currentPractice);
  els.scoreLine.textContent = "已提交。本版不自动评分。";
  els.analysisTable.innerHTML = `
    <div class="subjective-result">
      <section class="llm-grade-panel">
        <div class="llm-grade-header">
          <h4>LLM 批改</h4>
          <button id="gradeSubjective" type="button"${HAS_LOCAL_SERVER ? "" : " disabled"}>LLM 批改</button>
        </div>
        <div id="llmGradeStatus" class="llm-grade-status">${getLlmStatusText(savedGrading)}</div>
        <div id="llmGradeResult">${savedGrading ? renderLlmGrading(savedGrading) : ""}</div>
      </section>
      <section>
        <h4>你的作答</h4>
        ${renderPlainText(response || "尚未输入作答。")}
      </section>
      <section>
        <h4>${currentPractice.type === "translation" ? "参考译文" : "参考范文"}</h4>
        ${renderPlainText(reference)}
      </section>
      <section>
        <h4>范文与批改内容 / OCR 解析</h4>
        ${renderPlainText(analysis)}
      </section>
    </div>
  `;
  document.getElementById("gradeSubjective")?.addEventListener("click", gradeCurrentSubjective);
}

function getLlmStatusText(savedGrading) {
  if (savedGrading) return "已读取上次批改结果。";
  if (!HAS_LOCAL_SERVER) return "GitHub Pages 静态版不连接本地 LLM 服务，请在本地服务模式使用批改。";
  return "配置 API KEY 后可批改，可切换 DeepSeek V4 Flash / Pro。";
}

function renderLlmGrading(grading) {
  const list = (items) => Array.isArray(items) && items.length
    ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
    : "<p>暂无。</p>";
  const bandReason = grading.band_reason || grading.score_breakdown || "";
  const bandReasonHtml = typeof bandReason === "object"
    ? `<ul>${Object.entries(bandReason).map(([key, value]) => `<li><strong>${escapeHtml(key)}:</strong> ${escapeHtml(typeof value === "object" ? JSON.stringify(value) : value)}</li>`).join("")}</ul>`
    : `<p>${escapeHtml(bandReason || "暂无。")}</p>`;
  const corrections = Array.isArray(grading.corrections) && grading.corrections.length
    ? `<div class="correction-list">${grading.corrections.map((item) => `
        <div class="correction-item">
          <p><strong>原句/问题：</strong>${escapeHtml(item.original || item.error || "")}</p>
          <p><strong>建议修改：</strong>${escapeHtml(item.revision || "")}</p>
          <p><strong>原因：</strong>${escapeHtml(item.reason || "")}</p>
        </div>
      `).join("")}</div>`
    : "<p>暂无。</p>";
  return `
    <div class="llm-grade-result">
      <p><strong>Score:</strong> ${escapeHtml(grading.score ?? "-")}/15 <strong>Band:</strong> ${escapeHtml(grading.band || grading.level || "-")}</p>
      <p><strong>Overall:</strong> ${escapeHtml(grading.brief_comment || "")}</p>
      <h5>档次判断</h5>${bandReasonHtml}
      <h5>优点</h5>${list(grading.strengths)}
      <h5>问题</h5>${list(grading.problems)}
      <h5>勘误</h5>${corrections}
      <h5>修改建议</h5>${list(grading.revision_advice)}
      <h5>润色版本</h5>${renderPlainText(grading.polished_version || "暂无。")}
    </div>
  `;
}

async function loadLlmConfig() {
  if (!HAS_LOCAL_SERVER) {
    els.llmBaseUrl.value = "https://api.deepseek.com";
    els.llmModel.value = "deepseek-v4-flash";
    els.llmApiKey.value = "";
    els.llmConfigStatus.textContent = "GitHub Pages 静态版不保存 API KEY；请在本地服务模式配置 LLM。";
    return;
  }
  try {
    const response = await fetch("/api/llm-config");
    const config = await response.json();
    els.llmBaseUrl.value = config.base_url || "https://api.deepseek.com";
    els.llmModel.value = config.model || "deepseek-v4-flash";
    els.llmApiKey.value = "";
    els.llmConfigStatus.textContent = config.has_api_key ? "已配置 API KEY。" : "API KEY 为空。";
  } catch (error) {
    els.llmConfigStatus.textContent = `读取配置失败：${error.message}`;
  }
}

function openLlmSettings() {
  els.llmSettingsModal.classList.remove("hidden");
  loadLlmConfig();
  setTimeout(() => els.llmBaseUrl.focus(), 0);
}

function closeLlmSettings() {
  els.llmSettingsModal.classList.add("hidden");
}

async function saveLlmConfig() {
  if (!HAS_LOCAL_SERVER) {
    els.llmConfigStatus.textContent = "静态部署没有后端配置接口，请在本地服务模式保存 API KEY。";
    return;
  }
  els.llmConfigStatus.textContent = "保存中...";
  try {
    const payload = {
      base_url: els.llmBaseUrl.value.trim() || "https://api.deepseek.com",
      model: els.llmModel.value.trim() || "deepseek-v4-flash",
    };
    if (els.llmApiKey.value.trim()) payload.api_key = els.llmApiKey.value.trim();
    const response = await fetch("/api/llm-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const config = await response.json();
    if (!response.ok) throw new Error(config.error || "保存失败");
    els.llmBaseUrl.value = config.base_url;
    els.llmModel.value = config.model;
    els.llmApiKey.value = "";
    els.llmConfigStatus.textContent = config.has_api_key ? "配置已保存，API KEY 已设置。" : "配置已保存，API KEY 仍为空。";
  } catch (error) {
    els.llmConfigStatus.textContent = `保存失败：${error.message}`;
  }
}

async function gradeCurrentSubjective() {
  if (!isSubjectivePractice(currentPractice)) return;
  const status = document.getElementById("llmGradeStatus");
  const result = document.getElementById("llmGradeResult");
  if (!HAS_LOCAL_SERVER) {
    status.textContent = "GitHub Pages 静态版无法调用本地 LLM 服务。";
    return;
  }
  const responseText = getPracticeState().subjectiveResponse || document.getElementById("subjectiveResponse")?.value || "";
  if (!responseText.trim()) {
    status.textContent = "请先输入作答再批改。";
    return;
  }
  status.textContent = "正在请求 LLM 批改...";
  result.innerHTML = "";
  try {
    const response = await fetch("/api/grade-subjective", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: currentPractice.type,
        title: currentPractice.title,
        prompt: currentPractice.prompt,
        user_response: responseText,
        reference_answer: currentPractice.reference_answer,
        analysis_text: currentPractice.analysis_text,
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "批改失败");
    patchPracticeState({ llmGrading: payload.grading });
    status.textContent = `批改完成。Model: ${payload.model || ""}`;
    result.innerHTML = renderLlmGrading(payload.grading);
  } catch (error) {
    status.textContent = error.message;
  }
}

function renderAnalysis(score, userAnswers) {
  els.resultCard.classList.remove("hidden");
  if (isExamSuite(currentPractice)) {
    const examScore = calculateExamObjectiveScore(currentPractice, userAnswers);
    const subjective = getExamSubjectiveScores();
    const totalScore = examScore.objectiveScore + subjective.subjectiveScore;
    els.scoreLine.innerHTML = `
      <div class="suite-score">
        <div>
          <strong>总分估计</strong>
          <span>${subjective.gradedCount === 2 ? `${totalScore.toFixed(1)} / 710` : `${examScore.objectiveScore.toFixed(1)} / ${examScore.objectiveTotal.toFixed(1)}（主观待批改）`}</span>
        </div>
        <div>
          <strong>听力</strong>
          <span>${examScore.listening.correct}/${examScore.listening.total} · ${examScore.listening.weightedScore.toFixed(1)}/${examScore.listening.weightedTotal.toFixed(1)}</span>
        </div>
        ${renderListeningBreakdown(examScore.listening)}
        <div>
          <strong>阅读</strong>
          <span>${examScore.reading.rawCorrect}/${examScore.reading.rawTotal} · ${examScore.reading.weightedScore.toFixed(1)}/${examScore.reading.weightedTotal.toFixed(1)}</span>
        </div>
        <div>
          <strong>作文</strong>
          <span>${formatScaledScore(subjective.writing)}${subjective.writing === null ? "" : " / 106.5"}</span>
        </div>
        <div>
          <strong>翻译</strong>
          <span>${formatScaledScore(subjective.translation)}${subjective.translation === null ? "" : " / 106.5"}</span>
        </div>
      </div>
    `;
  } else if (isReadingSuite(currentPractice)) {
    const suiteScore = calculateReadingSuiteScore(currentPractice, userAnswers);
    els.scoreLine.innerHTML = `
      <div class="suite-score">
        <div>
          <strong>阅读估分</strong>
          <span>${suiteScore.weightedScore.toFixed(1)} / ${suiteScore.weightedTotal.toFixed(1)}</span>
        </div>
        <div>
          <strong>原始正确</strong>
          <span>${suiteScore.rawCorrect} / ${suiteScore.rawTotal}</span>
        </div>
        ${suiteScore.sections.map((section) => `
          <div>
            <strong>${escapeHtml(section.title)}</strong>
            <span>${section.correct}/${section.total} · ${section.weightedScore.toFixed(1)}/${section.weight.toFixed(1)}</span>
          </div>
        `).join("")}
      </div>
    `;
  } else if (currentPractice.type === "listening") {
    const listeningScore = calculateListeningScore(currentPractice, userAnswers);
    els.scoreLine.innerHTML = `
      <div class="suite-score">
        <div>
          <strong>听力估分</strong>
          <span>${listeningScore.weightedScore.toFixed(1)} / ${listeningScore.weightedTotal.toFixed(1)}</span>
        </div>
        <div>
          <strong>原始正确</strong>
          <span>${listeningScore.correct} / ${listeningScore.total}</span>
        </div>
        ${renderListeningBreakdown(listeningScore)}
      </div>
    `;
  } else {
    els.scoreLine.textContent = `Score: ${score}/${getQuestionNumbers(currentPractice).length}`;
  }
  const wrongRows = currentPractice.analysis.filter((row) => userAnswers[row.blank] !== row.answer_letter);
  const rows = wrongRows.map((row) => {
    const user = userAnswers[row.blank] || "-";
    const ok = user === row.answer_letter;
    const correctAnswer = row.answer_letter ? `${row.answer_letter}) ${escapeHtml(row.answer_word)}` : "未提取";
    return `
      <tr>
        ${isReadingSuite(currentPractice) || isExamSuite(currentPractice) ? `<td>${escapeHtml((row.sectionTitle || "").replace(/^.* Section /, "Section "))}</td>` : ""}
        <td>${row.blank}</td>
        <td>${escapeHtml(user)}</td>
        <td>${correctAnswer}</td>
        <td>${ok ? "✓" : "×"}</td>
        <td>${escapeHtml(row.explanation)}</td>
      </tr>
    `;
  }).join("");
  els.analysisTable.innerHTML = `
    ${isExamSuite(currentPractice) ? renderExamSubjectiveReview() : ""}
    <h4>错题解析</h4>
    ${wrongRows.length ? `
    <table>
      <thead>
        <tr>${isReadingSuite(currentPractice) || isExamSuite(currentPractice) ? "<th>Section</th>" : ""}<th>Blank</th><th>Your Answer</th><th>Correct</th><th>Result</th><th>Analysis</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    ` : `<p class="empty-analysis">本次客观题无错题。</p>`}
  `;
  if (isExamSuite(currentPractice)) bindExamSubjectiveGrading(userAnswers);
}

function getSafeSubjectiveReference(section) {
  const text = section?.reference_answer || "";
  if (!text) return "OCR 未提取到参考答案。";
  if (isSubjectiveTextMismatched(section, text)) return "参考答案疑似串题，已隐藏。请以原始解析 PDF/OCR 为准。";
  return text;
}

function getSafeSubjectiveAnalysis(section) {
  const text = section?.analysis_text || "";
  if (!text) return "暂无解析。";
  if (isSubjectiveTextMismatched(section, text)) return "解析内容疑似串到阅读题，已隐藏。请以原始解析 PDF/OCR 为准。";
  return text;
}

function isSubjectiveTextMismatched(section, text) {
  const value = String(text || "");
  if (section?.type === "writing") {
    return /【考点】|选词填空|空格处|Section [ABC]|Questions?\s+\d+\s+to\s+\d+/i.test(value);
  }
  if (section?.type === "translation") {
    const prompt = String(section.prompt || "");
    const promptHasYangshan = /洋山港|Yangshan Port/.test(prompt);
    const textLooksReading = /【考点】|选词填空|空格处|Section [ABC]|Questions?\s+\d+\s+to\s+\d+/i.test(value);
    const textLooksWrongTopic = promptHasYangshan && !/洋山港|Yangshan|port|harbor|deep-water|Shanghai/i.test(value);
    return textLooksReading || textLooksWrongTopic;
  }
  return false;
}

function renderExamSubjectiveReview() {
  const state = getPracticeState();
  const responses = state.examResponses || {};
  const grading = state.examSubjectiveGrading || {};
  const writing = currentPractice.sections.find((section) => section.type === "writing");
  const translation = currentPractice.sections.find((section) => section.type === "translation");
  return `
    <div class="subjective-result exam-subjective-review">
      ${[writing, translation].filter(Boolean).map((section) => `
        <section>
          <div class="exam-review-title">
            <h4>${escapeHtml(section.examPart || section.title)}</h4>
            <button type="button" data-grade-exam-subjective="${escapeHtml(section.type)}"${HAS_LOCAL_SERVER ? "" : " disabled"}>LLM 批改</button>
          </div>
          <div id="exam-grade-status-${escapeHtml(section.type)}" class="llm-grade-status">
            ${grading[section.type] ? `已批改：${escapeHtml(grading[section.type].score ?? "-")}/15` : getLlmStatusText(null)}
          </div>
          <div id="exam-grade-result-${escapeHtml(section.type)}">${grading[section.type] ? renderLlmGrading(grading[section.type]) : ""}</div>
          <h5>你的作答</h5>
          ${renderPlainText(responses[section.type] || "尚未输入作答。")}
          <h5>${section.type === "translation" ? "参考译文" : "参考范文"}</h5>
          ${renderPlainText(getSafeSubjectiveReference(section))}
          <h5>解析 / 范文点评</h5>
          ${renderPlainText(getSafeSubjectiveAnalysis(section))}
        </section>
      `).join("")}
    </div>
  `;
}

function bindExamSubjectiveGrading(userAnswers) {
  document.querySelectorAll("[data-grade-exam-subjective]").forEach((button) => {
    button.addEventListener("click", () => gradeExamSubjective(button.dataset.gradeExamSubjective, userAnswers));
  });
}

async function gradeExamSubjective(type, userAnswers) {
  if (!isExamSuite(currentPractice)) return;
  const section = currentPractice.sections.find((item) => item.type === type);
  const status = document.getElementById(`exam-grade-status-${type}`);
  const result = document.getElementById(`exam-grade-result-${type}`);
  const responseText = getPracticeState().examResponses?.[type] || "";
  if (!section || !status || !result) return;
  if (!HAS_LOCAL_SERVER) {
    status.textContent = "GitHub Pages 静态版无法调用本地 LLM 服务。";
    return;
  }
  if (!responseText.trim()) {
    status.textContent = "请先完成本部分作答再批改。";
    return;
  }
  status.textContent = "正在请求 LLM 批改...";
  result.innerHTML = "";
  try {
    const response = await fetch("/api/grade-subjective", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        title: section.title,
        prompt: section.prompt,
        user_response: responseText,
        reference_answer: section.reference_answer,
        analysis_text: section.analysis_text,
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "批改失败");
    const examSubjectiveGrading = {
      ...(getPracticeState().examSubjectiveGrading || {}),
      [type]: payload.grading,
    };
    patchPracticeState({ examSubjectiveGrading });
    const objective = calculateExamObjectiveScore(currentPractice, userAnswers || getPracticeState().userAnswers || {});
    const subjective = getExamSubjectiveScores();
    patchLatestHistoryRecord(currentPractice.id, {
      subjectiveScore: Number(subjective.subjectiveScore.toFixed(1)),
      estimatedTotalScore: Number((objective.objectiveScore + subjective.subjectiveScore).toFixed(1)),
      estimatedTotal: 710,
      examSubjectiveGrading,
    });
    renderAnalysis(getPracticeState().score || 0, userAnswers || getPracticeState().userAnswers || {});
  } catch (error) {
    status.textContent = error.message;
  }
}

function openDataOverview() {
  els.dataOverviewModal.classList.remove("hidden");
  renderDataOverview();
}

function closeDataOverview() {
  els.dataOverviewModal.classList.add("hidden");
}

function renderDataOverview() {
  const history = loadHistory().slice().reverse();
  if (!history.length) {
    els.dataOverviewContent.innerHTML = `<p class="empty-analysis">还没有历史记录。提交练习后会自动保存。</p>`;
    return;
  }
  const objective = history.filter((record) => Number.isFinite(record.percent));
  const recent = objective.slice(0, 10);
  const avg = recent.length ? Math.round(recent.reduce((sum, record) => sum + record.percent, 0) / recent.length) : 0;
  const weighted = objective.filter((record) => Number.isFinite(record.weightedScore));
  const weightedAvg = weighted.slice(0, 10).length
    ? (weighted.slice(0, 10).reduce((sum, record) => sum + record.weightedScore, 0) / weighted.slice(0, 10).length).toFixed(1)
    : "-";
  const totalScoreRecords = history.filter((record) => Number.isFinite(record.estimatedTotalScore));
  const recentTotalAvg = totalScoreRecords.slice(0, 5).length
    ? (totalScoreRecords.slice(0, 5).reduce((sum, record) => sum + record.estimatedTotalScore, 0) / totalScoreRecords.slice(0, 5).length).toFixed(1)
    : "-";
  const modules = buildOverviewModules(history);
  els.dataOverviewContent.innerHTML = `
    <div class="overview-summary">
      <div><strong>记录数</strong><span>${history.length}</span></div>
      <div><strong>近10次正确率</strong><span>${avg}%</span></div>
      <div><strong>近10次估分均值</strong><span>${weightedAvg}</span></div>
      <div><strong>近5次套卷总分</strong><span>${recentTotalAvg}</span></div>
    </div>
    <h4>模块概览</h4>
    <div class="overview-module-grid">
      ${modules.map((module) => `
        <div class="overview-module">
          <strong>${escapeHtml(module.label)}</strong>
          <span>${module.count} 次</span>
          <span>均值：${escapeHtml(module.average)}</span>
          <span>最近：${escapeHtml(module.latest)}</span>
          <small>波动：${escapeHtml(module.trend)}</small>
        </div>
      `).join("")}
    </div>
    <h4>最近记录</h4>
    <table>
      <thead><tr><th>时间</th><th>练习</th><th>模块</th><th>正确率</th><th>估分</th></tr></thead>
      <tbody>
        ${history.slice(0, 30).map((record) => `
          <tr>
            <td>${escapeHtml(new Date(record.savedAt).toLocaleString())}</td>
            <td>${escapeHtml(record.title || "")}</td>
            <td>${escapeHtml(record.module || record.type || "")}</td>
            <td>${Number.isFinite(record.percent) ? `${record.percent}% (${record.correct}/${record.total})` : "主观题"}</td>
            <td>${Number.isFinite(record.estimatedTotalScore) ? `${record.estimatedTotalScore}/${record.estimatedTotal}` : (Number.isFinite(record.weightedScore) ? `${record.weightedScore}/${record.weightedTotal}` : "-")}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

function buildOverviewModules(history) {
  const defs = [
    { key: "exam_suite", label: "模拟考试", pick: (record) => record.estimatedTotalScore ?? record.weightedScore },
    { key: "listening", label: "听力", pick: (record) => record.weightedScore },
    { key: "reading_suite", label: "阅读套卷", pick: (record) => record.weightedScore },
    { key: "cloze", label: "Section A", pick: (record) => record.percent },
    { key: "matching", label: "Section B", pick: (record) => record.percent },
    { key: "multiple_choice", label: "Section C", pick: (record) => record.percent },
    { key: "writing", label: "作文", pick: () => null },
    { key: "translation", label: "翻译", pick: () => null },
  ];
  return defs.map((def) => {
    const records = history.filter((record) => record.type === def.key);
    const values = records.map(def.pick).filter((value) => Number.isFinite(value)).map(Number);
    const average = values.length ? (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1) : "-";
    const latest = values.length ? values[0].toFixed(1) : "-";
    const trend = values.length >= 2 ? `${values[0] >= values[1] ? "+" : ""}${(values[0] - values[1]).toFixed(1)}` : "-";
    return {
      label: def.label,
      count: records.length,
      average,
      latest,
      trend,
    };
  });
}

function underlineSelection() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !els.practiceView.contains(selection.anchorNode)) return;
  const range = selection.getRangeAt(0);
  const existing = closestUnderline(selection.anchorNode) || closestUnderline(selection.focusNode);
  if (existing && range.intersectsNode(existing)) {
    unwrapNode(existing);
    selection.removeAllRanges();
    return;
  }
  const selectedUnderlines = Array.from(els.practiceView.querySelectorAll(".manual-underline"))
    .filter((node) => range.intersectsNode(node));
  if (selectedUnderlines.length) {
    selectedUnderlines.forEach(unwrapNode);
    selection.removeAllRanges();
    return;
  }
  const mark = document.createElement("span");
  mark.className = "manual-underline";
  try {
    range.surroundContents(mark);
    selection.removeAllRanges();
  } catch {
    document.execCommand("underline");
  }
}

function closestUnderline(node) {
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return element?.closest?.(".manual-underline");
}

function unwrapNode(node) {
  const parent = node.parentNode;
  while (node.firstChild) parent.insertBefore(node.firstChild, node);
  parent.removeChild(node);
  parent.normalize();
}

function renderTimer() {
  const min = String(Math.floor(timerSeconds / 60)).padStart(2, "0");
  const sec = String(timerSeconds % 60).padStart(2, "0");
  els.timer.textContent = `${min}:${sec}`;
  const elapsedRatio = timerTotalSeconds
    ? Math.min(1, Math.max(0, (timerTotalSeconds - timerSeconds) / timerTotalSeconds))
    : 0;
  els.timerProgress.style.transform = `scaleX(${elapsedRatio})`;
}

function setTimerMinutes(minutes) {
  const safeMinutes = Math.max(1, Math.min(240, Number(minutes) || 8));
  timerTotalSeconds = Math.round(safeMinutes * 60);
  timerSeconds = timerTotalSeconds;
}

function promptTimerMinutes() {
  const currentMinutes = Math.max(1, Math.round(timerSeconds / 60));
  const input = prompt("输入计时时间（分钟）", String(currentMinutes));
  if (input === null) return;
  const minutes = Number(input);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    alert("请输入大于 0 的分钟数。");
    return;
  }
  stopTimer();
  setTimerMinutes(minutes);
  renderTimer();
}

function startTimer() {
  if (timerHandle) return;
  timerHandle = setInterval(() => {
    timerSeconds = Math.max(0, timerSeconds - 1);
    renderTimer();
    if (timerSeconds === 0) stopTimer();
  }, 1000);
}

function stopTimer() {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

function resetTimer() {
  stopTimer();
  setTimerMinutes(currentPractice?.recommended_minutes || Math.max(1, timerTotalSeconds / 60));
  renderTimer();
}

function setReadingMode(enabled) {
  document.body.classList.toggle("reading-mode", enabled);
  if (els.toggleReadingMode) {
    els.toggleReadingMode.textContent = enabled ? "退出阅读模式" : "阅读模式";
  }
}

function setSplitView(enabled) {
  document.body.classList.toggle("split-view", enabled);
  if (els.toggleSplitView) {
    els.toggleSplitView.textContent = enabled ? "退出分栏" : "左右分栏";
  }
}

function toggleSplitView() {
  setSplitView(!document.body.classList.contains("split-view"));
}

function toggleReadingMode() {
  setReadingMode(!document.body.classList.contains("reading-mode"));
}

async function init() {
  const responses = await Promise.all(DATA_URLS.map((url) => fetch(url)));
  const datasets = await Promise.all(responses.map((response) => response.json()));
  appData = {
    version: 1,
    title: "CET6 Practice",
    sets: withReadingSuites(datasets.flatMap((data) => data.sets || [])),
  };
  await hydrateUserState();
  recomputeHistoryScores();
  renderSetList();
  renderTimer();
  if (HAS_LOCAL_SERVER) loadLlmConfig();
}

els.submitPractice.addEventListener("click", submitPractice);
els.timerDisplay.addEventListener("click", promptTimerMinutes);
els.startTimer.addEventListener("click", startTimer);
els.pauseTimer.addEventListener("click", stopTimer);
els.resetTimer.addEventListener("click", resetTimer);
els.toggleSplitView?.addEventListener("click", toggleSplitView);
els.toggleReadingMode?.addEventListener("click", toggleReadingMode);
els.openDataOverview?.addEventListener("click", openDataOverview);
els.closeDataOverview?.addEventListener("click", closeDataOverview);
els.dataOverviewModal?.addEventListener("click", (event) => {
  if (event.target.dataset.closeOverview) closeDataOverview();
});
els.resetProgress.addEventListener("click", () => {
  if (confirm("确定清空本地练习进度？")) {
    localStorage.removeItem(STORAGE_KEY);
    if (HAS_LOCAL_SERVER) queueServerStateSync();
    renderSetList();
    markActivePractice();
    if (currentPractice) {
      renderAnswerSheet(currentPractice);
      restoreAnswers();
    }
  }
});

els.openLlmSettings.addEventListener("click", openLlmSettings);
els.closeLlmSettings.addEventListener("click", closeLlmSettings);
els.llmSettingsModal.addEventListener("click", (event) => {
  if (event.target.dataset.closeModal) closeLlmSettings();
});
els.saveLlmConfig.addEventListener("click", saveLlmConfig);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.llmSettingsModal.classList.contains("hidden")) {
    closeLlmSettings();
    return;
  }
  if (event.key === "Escape" && !els.dataOverviewModal.classList.contains("hidden")) {
    closeDataOverview();
    return;
  }
  if (event.key === "Escape" && document.body.classList.contains("reading-mode")) {
    setReadingMode(false);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "u") {
    event.preventDefault();
    underlineSelection();
    return;
  }
  const target = getOptionInteractionTarget(event);
  if (target && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    activateOptionTarget(target, "choose");
  }
});

document.addEventListener("click", (event) => {
  const target = getOptionInteractionTarget(event);
  if (!target) return;
  event.preventDefault();
  activateOptionTarget(target, "choose");
});

document.addEventListener("contextmenu", (event) => {
  const target = getOptionInteractionTarget(event);
  if (!target) return;
  event.preventDefault();
  activateOptionTarget(target, "exclude");
});

init().catch((error) => {
  els.emptyState.innerHTML = `<h2>加载失败</h2><p>${escapeHtml(error.message)}</p><p>如果是直接双击打开，请改用本目录下的 start_server.ps1 启动本地网页。</p>`;
});

