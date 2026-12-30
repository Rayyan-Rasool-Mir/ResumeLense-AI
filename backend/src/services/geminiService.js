const {GoogleGenAI, Type, PagedItem} = require("@google/genai");
const {z, unknown} = require("zod");

const env = require("../config/env");
const ApiError = require("../utils/ApiError");
const { de, en } = require("zod/v4/locales");

const ai = env.geminiApiKey
        ? new GoogleGenAI({apiKey: env.geminiApiKey})
        : null;

const responseSchema = {
    type: Type.OBJECT,
    required: [
        "atsScore",
        "scoreBreakdown",
        "issues",
        "strengths",
        "bulletRewrites",
        "keywordsPresent",
        "keywordsMissing",
        "summary",
    ],
    properties: {
        atsScore: {type: Type.NUMBER, description: "The overall ATS score (0-100)"},
        scoreBreakdown: {
            type: Type.OBJECT,
            required: ["keywords", "formatting", "impact", "clarity"],
            properties: {
                keywords: {type: Type.NUMBER, description: "Score for keyword usage (0-25)"},
                formatting: {type: Type.NUMBER, description: "Score for formatting (0-25)"},
                impact: {type: Type.NUMBER, description: "Score for impact (0-25)"},
                clarity: {type: Type.NUMBER, description: "Score for clarity (0-25)"},
            },
        },
        issues: {
            type: Type.ARRAY,
            description: "Exactly 5 prioritized issues found in the resume",
            items: {
                type: Type.OBJECT,
                required: ["title","severity", "explanation", "fix"],
                properties: {
                    title: {type: Type.STRING},
                    severity: {type: Type.STRING, enum: ["low", "medium", "high"]},
                    explanation: {type: Type.STRING},
                    fix: {type: Type.STRING},
                },
            },
        },
        strengths: {
            type: Type.ARRAY,
            description: "Exactly 5 prioritized strengths found in the resume",
            items: {
                type: Type.OBJECT,
                required: ["title", "evidence"],
                properties: {
                    title: {type: Type.STRING},
                    evidence: {type: Type.STRING},
                },
            },
        },
        bulletRewrites: {
            type: Type.ARRAY,
            description: "5-10 weak bullet points rewritten to be stronger and ATS-friendly",
            items: {
                type: Type.OBJECT,
                required: ["section", "original", "rewritten", "rationale"],
                properties: {
                    section: {type: Type.STRING},
                    original: {type: Type.STRING},
                    rewritten: {type: Type.STRING},
                    rationale: {type: Type.STRING},
                },
            },
        },
        keywordsPresent: {type: Type.ARRAY, items: {type: Type.STRING}},
        keywordsMissing: {type: Type.ARRAY, items: {type: Type.STRING}},
        summary: {
            type: Type.STRING,
            description: "Summary of the resume analysis in one short paragraph",
        },
    }
}

const analysisValidator = z.object({
    atsScore: z.number().min(0).max(100),
    scoreBreakdown: z.object({
        keywords: z.number().min(0).max(25),
        formatting: z.number().min(0).max(25),
        impact: z.number().min(0).max(25),
        clarity: z.number().min(0).max(25),
    }),
    issues: z.array(z.object({
        title: z.string(),
        severity: z.enum(["low", "medium", "high"]),
        explanation: z.string(),
        fix: z.string(),
    })).min(1),
    strengths: z.array(z.object({
        title: z.string(),
        evidence: z.string(),
    })).min(1),
    bulletRewrites: z.array(z.object({
        section: z.string(),
        original: z.string(),
        rewritten: z.string(),
        rationale: z.string(),
    })).default([]),
    keywordsPresent: z.array(z.string()).default([]),
    keywordsMissing: z.array(z.string()).default([]),
    summary: z.string(),
})

function buildPrompt({rawText, targetRole}) {
    return [
        "You are a senior technical recruiter and resume expert. You are tasked with analyzing a resume for a specific role and providing an ATS score, a breakdown of the score, prioritized issues and strengths, rewritten bullet points, keywords present and missing, and a summary.",
        targetRole ? `The target role is: ${targetRole}` : "No specific target role was provided - assess for the role the candidate is most likely applying for based on the resume content.",
        "",
        "Score the resume on a scale of 0-100, with 100 being a perfect match for the target role. Provide a breakdown of the score into four categories: keywords, formatting, impact, and clarity, each scored out of 25.",
        "Return exactly 5 prioritized issues, 5 standout strengths and 5-10 weak bullet points that need to be rewritten to be stringer, quantified and ATS-friendly.",
        "Rewrites must preserve the original meaning of the bullet point, but make it more impactful and ATS-friendly. Provide a rationale for each rewrite.",
        "Identify keywords present and missing from the resume based on the target role.",
        "Be specific and and evidence-based - cite phrasing from the resume in explanations. Avoid generic statements.",
        "Provide a summary of the resume analysis in one short paragraph.",
        "",
        "RESUME TEXT:",
        "------------------------------------------------",
        rawText,
        "------------------------------------------------",
    ].join("\n");
}

async function callGemini(prompt){
    const result = await ai.models.generateContent({
        model: env.geminiModel,
        contents: [{role: "user", parts: [{text: prompt}]}],
        config: {
            responseMimeType: "application/json",
            responseSchema,
            temperature: 0.4,
        },
    });

    const text =
        typeof result.text === "function" ? result.text() : result.text;
    if(!text) throw new Error("Empty response from Gemini API");
    
    return{
        text,
        usage: result.usageMeta || {},
    };
}

async function analyzeResume({rawText, targetRole}){
    if(!ai){
        throw ApiError.internal("Gemini API key not configured on the server");
    }

    const prompt = buildPrompt({rawText, targetRole});
    let lastErr;

    for(let attempt = 1; attempt <= 2; attempt++){
        try {
            const {text, usage} = await callGemini(prompt);
            const parsed = JSON.parse(text);
            const validated = analysisValidator.parse(parsed);
            return {
                analysis: validated,
                model: env.geminiModel,
                promptTokens: usage.promptTokenCount,
                responseTokens: usage.candidatesTokenCount,
            };
        } catch (err){
            lastErr = err;
            if(attempt === 2){
                break;
            }
        }
    }
    throw ApiError.internal(
        `Gemini analysis failed: ${lastErr.message || "unknown error"}`
    );
}

module.exports = { analyzeResume };