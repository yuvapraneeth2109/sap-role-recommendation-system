# SAP Automatic Role Recommendation System

An advisory workbench for **SAP Security Administrators**. You enter the transaction codes a new role needs; the system finds the historical roles that use them, takes the authorization objects/fields **only from USOBT_C (SU24)**, pulls the matching historical values from **AGR_1251**, scores every value deterministically, and then asks an LLM to choose and explain **within that evidence only**. Every item is accepted, edited or rejected by a human. **Phase 1 never connects to SAP and never creates roles.**

Hosted on **Vercel** (Next.js) with a **Neon Postgres** database — no localhost needed.

---

## How the "RAG" works (and why it is not a vector database)

| Step | What happens | Where |
|---|---|---|
| Retrieve | Exact SQL joins: input TCODES → `AGR_TCODES` (candidate roles) → `USOBT_C` (object/field scope) → `AGR_1251` (values of candidate roles, restricted to that scope) | `src/lib/server/analysis.ts` |
| Augment | Values are aggregated per object/field: role coverage, per-transaction consistency, transaction coverage, volume → **evidence score 0–100** (spec §4.4) + risk flags | `src/lib/engine/scoring.ts` |
| Generate | Only the filtered evidence (role aliases, counts, SU24 proposals) is sent to the LLM with a strict JSON schema | `src/lib/engine/llm-contract.ts` |
| Validate | Invented object/field → whole answer rejected, 1 retry, then fail safe. Values not in the evidence → rejected. Model confidence ignored (app score wins). Unknown roles removed. | `validateLlmResponse` |

SAP authorizations need **exact** matches. Embedding/similarity search would happily return "similar" objects or values that the role does not need — exactly what the spec forbids — so retrieval is deterministic SQL. If the LLM is down, everything except the AI explanations still works (AC-12).

---

## Deploy on Vercel — baby steps (≈ 15 minutes, free)

### 1. Import the GitHub repo
1. Go to **https://vercel.com** → sign in with GitHub.
2. **Add New… → Project** → pick `yuvapraneeth2109/sap-role-recommendation-system` → **Import**.
3. Framework is detected as **Next.js**. Do **not** click Deploy yet if it lets you add env vars first — otherwise let it deploy (it will show "Setup incomplete" until step 3) and continue.

### 2. Add the free Postgres database (Neon)
1. In the Vercel project → **Storage** tab → **Create Database** → **Neon (Serverless Postgres)** → Free plan → region **Mumbai (ap-south-1)** or **Singapore** → **Create**.
2. **Connect** it to the project (all environments). Vercel adds `DATABASE_URL` automatically.

Tables are created automatically on the first request — there is no migration step.

### 3. Add environment variables
Login needs **no** environment variables (the session secret is generated automatically and stored in the database). Only the AI step needs these — Project → **Settings → Environment Variables** → add (Production + Preview):

| Name | Value |
|---|---|
| `CRON_SECRET` | optional — any random string; enables the daily retention clean-up |
| `LLM_PROVIDER` | `groq` (free) — or `azure` / `openai` / `openrouter` |
| `LLM_API_KEY` | your key (Groq: https://console.groq.com/keys → Create API Key) |
| `LLM_MODEL` | `llama-3.3-70b-versatile` for Groq |

Azure OpenAI (recommended by the spec for the client): `LLM_PROVIDER=azure`, `LLM_BASE_URL=https://<resource>.openai.azure.com/openai/deployments/<deployment>`, `LLM_MODEL=<deployment>`, `AZURE_OPENAI_API_VERSION=2024-10-21`.

### 4. Redeploy
**Deployments** tab → the latest deployment → **⋯ → Redeploy**. Open `https://<your-app>.vercel.app/api/health` — you want `"status":"ok"`.

### 5. Access
By default the app has **no login**: anyone with the URL works as one administrator (all roles). **Only share the URL with people who may see the client's SAP data.**
To require login, add the environment variable `AUTH_MODE=login` and redeploy; then:

1. Open the app → sign in as **`admin`** / **`admin`**. This creates the **Application Administrator**, and you must choose a new password (12+ characters, upper case, lower case, digit) before anything else works.
2. **Users** → create your working account with role **Security Administrator** (and an **Auditor** if needed).
   Segregation of duties: the admin account cannot also approve; use two accounts.
3. Sign out, sign in as the Security Administrator.

### 6. Load data → Data sources
Upload **AGR_TCODES**, **USOBT_C** and **AGR_1251**. Columns are auto-mapped (technical names like `AGR_NAME`, `TCODE`, `OBJECT`, `FIELD`, `LOW`, `HIGH` and SE16N/ALV labels such as "Authorization Object", "Extended name"). Check the preview, then **Import and activate**.

### 7. Run an analysis
**New analysis** → paste TCODEs → **Analyse**. The AI step runs automatically afterwards. Review in **Recommendations**, choose a name in **Role names**, finish in **Final review**, download from **Export** (PDF / Excel / CSV / JSON).

---

## Extracting the data from SAP (do this right, or results are wrong)

Use **SE16N** (or SE16H) and download as **CSV / unconverted text**, never legacy `.xls`:

| Table | Columns needed | Notes |
|---|---|---|
| `AGR_TCODES` | `AGR_NAME`, `TCODE` (`TYPE` optional) | all single roles |
| `USOBT_C` | `NAME`, `TYPE`, `OBJECT`, `FIELD`, `LOW`, `HIGH` | the **whole** table; only `TYPE = TR` is used by default |
| `AGR_1251` | `AGR_NAME`, `OBJECT`, `AUTH`, `FIELD`, `LOW`, `HIGH`, `DELETED` | rows with `DELETED = X` are kept for audit but excluded |

The importer warns about: exactly 65,535/1,048,575 rows (Excel truncation), single-digit `ACTVT` values (Excel stripped the leading zero), rows with missing keys, roles in AGR_TCODES without AGR_1251 data, and stale extracts.

---

## Users and permissions

| Role | Can |
|---|---|
| Security Administrator | upload data, run analyses, run AI step, accept/edit/reject, choose role name, finalize, export |
| Auditor | read everything, export, audit log |
| Application Administrator | configuration (weights, thresholds, naming template, AI settings, retention), users, audit log — **no approval** |

Logins lock for 15 min after 5 failures. Sessions are signed JWT cookies (8 h, httpOnly). New users and admin password resets must change their password at the next login. Optional overrides: `AUTH_SECRET` (own signing secret) and `BOOTSTRAP_ADMIN_PASSWORD` (different first password).

---

## Configuration highlights (Configuration page — versioned, audited)

* **Role naming template** — until "configured" is ticked, every role name is *provisional* and cannot be compliant (spec §6). SAP hard limits always apply (30 chars, no `SAP_*`, uniqueness vs. AGR_TCODES).
* **Weights** — relevance 60/25/15, evidence 40/30/20/10 (spec defaults).
* **Thresholds** — min 3 supporting roles (else capped at 60), High ≥ 75, Medium ≥ 50, inclusion 50 %, conflict minority 20 %.
* **SU24 guard** — historical values outside the USOBT_C proposal of the input transactions are flagged *Beyond SU24 proposal* and excluded from suggestions (they come from other transactions in the same historical role).
* **AI** — temperature 0.1, anonymized role aliases by default.

---

## Local development (optional)

```bash
cd ~/Desktop/sap-role-recommendation-system
npm install
cp .env.example .env.local     # then fill DATABASE_URL etc.
npm run dev                    # http://localhost:3000
npm test                       # engine unit tests (spec scenarios + acceptance criteria)
```

---

## Project layout

```
src/lib/engine/      pure, unit-tested logic: config, normalization, mapping, scoring, naming, LLM contract
src/lib/server/      database, auth, datasets import, analysis pipeline, LLM gateway, exports, audit
src/app/api/         REST API (spec §13): /api/analyses, /candidate-roles, /recommendations, /decisions, /role-names, /llm, /export, /finalize …
src/app/(app)/       UI: dashboard, new analysis, analysis workspace, history, data sources, configuration, audit, users
tests/               node:test unit tests
```

---

## Known limits — read before production use

* **Vercel Hobby (free) is for personal, non-commercial use.** For a paying client, move to Vercel Pro or the client's own hosting.
* **Neon free tier = 0.5 GB.** A large AGR_1251 (millions of rows) will not fit; use Neon Launch or the client's Postgres. "Delete rows of superseded snapshots" is on by default to save space.
* **Authentication** is username/password. The spec asks for SSO/enterprise auth — add an OIDC provider (Azure AD / Entra ID) before go-live.
* **LLM data control**: the spec requires an enterprise endpoint with contractual data controls (e.g. Azure OpenAI). The free Groq setup is for development/demo only.
* **Very large Excel files** are parsed in the browser; for files above ~50 MB use CSV (streamed).
