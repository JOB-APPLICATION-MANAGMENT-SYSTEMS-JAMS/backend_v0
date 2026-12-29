import { AppError, conflict, forbidden, notFound, validation } from "../core/errors";
import { config } from "../core/config";
import { all, get, run, parseJson } from "../core/db";
import { newId, nowIso } from "../util/id";

const QUESTION_COUNT = 8;
const TIME_LIMIT_MS = 10 * 60_000;

type Question = {
  id: string;
  category: string;
  prompt: string;
  choices: string[];
  answer: number;
  rationale: string;
};

function providerError(message = "The assessment service could not complete this request") {
  return new AppError("AI_PROVIDER_FAILED", 502, message);
}

function canReview(user: any) {
  const allowedEmails = String(process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return String(user?.role ?? "member") === "admin" || allowedEmails.includes(String(user?.email ?? "").toLowerCase());
}

function parseQuestionSet(content: string): Question[] {
  let value: unknown;
  try {
    value = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
  } catch {
    throw providerError("The assessment service returned an invalid question set");
  }
  const items = (value as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(items) || items.length !== QUESTION_COUNT) {
    throw providerError("The assessment service returned an incomplete question set");
  }
  return items.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw providerError("The assessment service returned a malformed question");
    }
    const q = item as Record<string, unknown>;
    if (
      typeof q.prompt !== "string" ||
      q.prompt.trim().length < 20 ||
      q.prompt.length > 700 ||
      !Array.isArray(q.choices) ||
      q.choices.length !== 4 ||
      q.choices.some((choice) => typeof choice !== "string" || choice.length > 300) ||
      !Number.isInteger(q.answer) ||
      Number(q.answer) < 0 ||
      Number(q.answer) > 3 ||
      typeof q.rationale !== "string" ||
      q.rationale.trim().length < 8 ||
      q.rationale.length > 600
    ) {
      throw providerError("The assessment service returned a malformed question");
    }
    return {
      id: `q${index + 1}`,
      category: typeof q.category === "string" ? q.category.trim().slice(0, 60) : "Practical knowledge",
      prompt: q.prompt.trim(),
      choices: q.choices.map((choice: string) => choice.trim()),
      answer: Number(q.answer),
      rationale: q.rationale.trim(),
    };
  });
}

async function generateQuestions(trade: string, specializations: string[]) {
  const { baseUrl, apiKey, model, timeoutMs } = config.assessmentAi;
  if (!baseUrl || !apiKey || !model) {
    throw new AppError("AI_NOT_CONFIGURED", 503, "AI assessment is not configured. Ask the platform administrator to configure the assessment provider.");
  }

  let endpoint: URL;
  try {
    endpoint = new URL(`${baseUrl}/chat/completions`);
    if (endpoint.protocol !== "https:" && endpoint.hostname !== "localhost" && endpoint.hostname !== "127.0.0.1") {
      throw new Error("HTTPS required");
    }
  } catch {
    throw new AppError("AI_NOT_CONFIGURED", 503, "The assessment AI endpoint must be a valid HTTPS URL");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      temperature: 0.8,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "Create a fair professional knowledge assessment. Return only a JSON object with a questions array. " +
            `Return exactly ${QUESTION_COUNT} original multiple-choice questions. Each item must have prompt, category, choices (exactly four distinct strings), answer (zero-based integer), and rationale. ` +
            "Questions must test safe practical judgment, technical understanding, and troubleshooting in realistic work scenarios. " +
            "Avoid trick questions, personal data, local legal claims, and facts that depend on a specific brand. Do not repeat a known question verbatim.",
        },
        {
          role: "user",
          content: JSON.stringify({ trade, specializations, variation: newId() }),
        },
      ],
    }),
  }).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw providerError("The assessment AI provider timed out. Please try again.");
    }
    throw providerError();
  });

  if (!response.ok) {
    console.error(`[assessment] provider returned HTTP ${response.status}`);
    throw providerError();
  }
  const payload = (await response.json().catch(() => null)) as
    | { choices?: { message?: { content?: unknown } }[] }
    | null;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw providerError("The assessment AI provider returned no question content");
  return parseQuestionSet(content);
}

function publicQuestions(questions: Question[]) {
  return questions.map(({ id, category, prompt, choices }) => ({ id, category, prompt, choices }));
}

async function proForUser(userId: string) {
  const pro = await get<any>("SELECT id, trade, specializations FROM pro_profiles WHERE user_id = ?", userId);
  if (!pro) throw validation("Create a professional profile before starting an assessment");
  return pro;
}

export async function currentAssessment(userId: string) {
  const pro = await proForUser(userId);
  const row = await get<any>("SELECT * FROM pro_assessments WHERE pro_id = ? ORDER BY created_at DESC LIMIT 1", pro.id);
  if (!row) return { attempt: null };
  const review = await get<any>("SELECT score, note, reviewed_at FROM pro_assessment_reviews WHERE assessment_id = ?", row.id);
  const questions = parseJson<Question[]>(row.questions, []);
  const answers = parseJson<Record<string, number>>(row.answers, {});
  const isActive = !row.submitted_at && Date.parse(row.expires_at) > Date.now();
  return {
    attempt: {
      id: row.id,
      status: row.submitted_at ? "submitted" : isActive ? "in_progress" : "expired",
      started_at: row.started_at,
      expires_at: row.expires_at,
      submitted_at: row.submitted_at,
      questions: isActive ? publicQuestions(questions) : [],
      score: row.ai_score,
      feedback: row.ai_feedback,
      answers: row.submitted_at ? answers : undefined,
      review: review ? { score: review.score, note: review.note, reviewed_at: review.reviewed_at } : null,
      competency_score: review && row.ai_score != null ? Math.round((Number(row.ai_score) + Number(review.score)) / 2) : null,
      question_review: row.submitted_at
        ? questions.map((q) => ({
            id: q.id,
            selected: answers[q.id] ?? null,
            correct: q.answer,
            rationale: q.rationale,
          }))
        : undefined,
    },
  };
}

export async function startAssessment(userId: string) {
  const pro = await proForUser(userId);
  const previous = await get<any>(
    "SELECT * FROM pro_assessments WHERE pro_id = ? AND submitted_at IS NULL ORDER BY created_at DESC LIMIT 1",
    pro.id
  );
  if (previous && Date.parse(previous.expires_at) > Date.now()) {
    return {
      id: previous.id,
      started_at: previous.started_at,
      expires_at: previous.expires_at,
      duration_seconds: TIME_LIMIT_MS / 1000,
      questions: publicQuestions(parseJson<Question[]>(previous.questions, [])),
      resumed: true,
    };
  }

  const specializations = parseJson<string[]>(pro.specializations, []);
  const questions = await generateQuestions(pro.trade, specializations);
  const now = new Date();
  const id = newId();
  const expiresAt = new Date(now.getTime() + TIME_LIMIT_MS).toISOString();
  await run(
    `INSERT INTO pro_assessments (id, pro_id, questions, started_at, expires_at, ai_model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    pro.id,
    JSON.stringify(questions),
    now.toISOString(),
    expiresAt,
    config.assessmentAi.model,
    now.toISOString()
  );
  return {
    id,
    started_at: now.toISOString(),
    expires_at: expiresAt,
    duration_seconds: TIME_LIMIT_MS / 1000,
    questions: publicQuestions(questions),
    resumed: false,
  };
}

export async function submitAssessment(userId: string, assessmentId: string, submitted: { question_id: string; answer: number }[]) {
  const pro = await proForUser(userId);
  const row = await get<any>("SELECT * FROM pro_assessments WHERE id = ? AND pro_id = ?", assessmentId, pro.id);
  if (!row) throw notFound("Assessment");
  if (row.submitted_at) throw conflict("This assessment has already been submitted");
  if (Date.parse(row.expires_at) < Date.now()) throw conflict("The 10-minute assessment time limit has expired");

  const questions = parseJson<Question[]>(row.questions, []);
  const validIds = new Set(questions.map((q) => q.id));
  if (submitted.some((answer) => !validIds.has(answer.question_id))) throw validation("An answer refers to an unknown question");
  const answers: Record<string, number> = {};
  for (const answer of submitted) {
    if (Object.prototype.hasOwnProperty.call(answers, answer.question_id)) throw validation("Each question can only have one answer");
    answers[answer.question_id] = answer.answer;
  }
  const correctCount = questions.filter((q) => answers[q.id] === q.answer).length;
  const score = Math.round((correctCount / questions.length) * 100);
  const feedback =
    score >= 90
      ? "Strong result on this generated knowledge check. It is not, by itself, proof of professional competence."
      : score >= 70
        ? "Good foundation with a few areas to revisit. This result is not, by itself, proof of professional competence."
        : score >= 50
          ? "Some answers show a foundation; review the explanations before retaking. This result is not proof of professional competence."
          : "Use the explanations as a study guide and try again later. This result is not proof of professional competence.";
  const submittedAt = nowIso();
  const changed = await run(
    `UPDATE pro_assessments SET answers = ?, submitted_at = ?, ai_score = ?, ai_feedback = ?
     WHERE id = ? AND pro_id = ? AND submitted_at IS NULL AND expires_at >= ?`,
    JSON.stringify(answers),
    submittedAt,
    score,
    feedback,
    assessmentId,
    pro.id,
    submittedAt
  );
  if (!changed) throw conflict("The assessment has already been submitted or its time limit expired");
  return {
    id: assessmentId,
    score,
    feedback,
    submitted_at: submittedAt,
    question_review: questions.map((q) => ({
      id: q.id,
      selected: answers[q.id] ?? null,
      correct: q.answer,
      rationale: q.rationale,
    })),
  };
}

export async function assessmentQueue(userId: string) {
  const reviewer = await get<any>("SELECT id, email, role FROM users WHERE id = ?", userId);
  if (!canReview(reviewer)) {
    throw forbidden("FORBIDDEN", "Only a platform reviewer can evaluate assessments");
  }
  const rows = await all<any>(
    `SELECT a.id, a.pro_id, a.questions, a.answers, a.ai_score, a.ai_feedback, a.submitted_at, p.display_name, p.trade
     FROM pro_assessments a
     JOIN pro_profiles p ON p.id = a.pro_id
     LEFT JOIN pro_assessment_reviews r ON r.assessment_id = a.id
     WHERE a.submitted_at IS NOT NULL AND r.id IS NULL
     ORDER BY a.submitted_at ASC`
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      pro_id: row.pro_id,
      pro_name: row.display_name,
      trade: row.trade,
      ai_score: row.ai_score,
      ai_feedback: row.ai_feedback,
      submitted_at: row.submitted_at,
      responses: parseJson<Question[]>(row.questions, []).map((question) => ({
        category: question.category,
        prompt: question.prompt,
        choices: question.choices,
        selected: parseJson<Record<string, number>>(row.answers, {})[question.id] ?? null,
        correct: question.answer,
        rationale: question.rationale,
      })),
    })),
  };
}

export async function reviewAssessment(userId: string, assessmentId: string, score: number, note: string) {
  const reviewer = await get<any>("SELECT id, email, role FROM users WHERE id = ?", userId);
  if (!canReview(reviewer)) {
    throw forbidden("FORBIDDEN", "Only a platform reviewer can evaluate assessments");
  }
  const row = await get<any>(
    `SELECT a.*, p.user_id FROM pro_assessments a
     JOIN pro_profiles p ON p.id = a.pro_id WHERE a.id = ?`,
    assessmentId
  );
  if (!row || !row.submitted_at) throw notFound("Submitted assessment");
  if (row.user_id === userId) throw forbidden("FORBIDDEN", "A reviewer cannot evaluate their own assessment");
  const existing = await get<any>("SELECT id FROM pro_assessment_reviews WHERE assessment_id = ?", assessmentId);
  if (existing) throw conflict("This assessment already has an expert evaluation");
  const reviewedAt = nowIso();
  await run(
    `INSERT INTO pro_assessment_reviews (id, assessment_id, reviewer_id, score, note, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    newId(),
    assessmentId,
    userId,
    score,
    note.trim(),
    reviewedAt
  );
  return {
    assessment_id: assessmentId,
    ai_score: Number(row.ai_score),
    expert_score: score,
    competency_score: Math.round((Number(row.ai_score) + score) / 2),
    reviewed_at: reviewedAt,
  };
}

export async function publicCompetency(proId: string) {
  const row = await get<any>(
    `SELECT a.ai_score, a.submitted_at, r.score AS expert_score, r.note AS expert_note, r.reviewed_at
     FROM pro_assessments a
     JOIN pro_assessment_reviews r ON r.assessment_id = a.id
     WHERE a.pro_id = ? ORDER BY a.submitted_at DESC LIMIT 1`,
    proId
  );
  if (!row) return null;
  return {
    score: Math.round((Number(row.ai_score) + Number(row.expert_score)) / 2),
    ai_score: Number(row.ai_score),
    expert_score: Number(row.expert_score),
    expert_note: row.expert_note,
    assessed_at: row.submitted_at,
    reviewed_at: row.reviewed_at,
    methodology: "50% AI-generated, answer-key-scored assessment + 50% independent JAMS expert evaluation.",
  };
}
