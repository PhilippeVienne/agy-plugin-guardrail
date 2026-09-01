# 🛡️ agy-plugin-guardrail

[![CI](https://github.com/PhilippeVienne/agy-plugin-guardrail/actions/workflows/ci.yml/badge.svg)](https://github.com/PhilippeVienne/agy-plugin-guardrail/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-8A2BE2)](https://github.com/google/antigravity)

> **Plugin de sécurité et harness d'auto-mode inspiré de Claude Code pour la CLI Antigravity (`agy`).**

`agy-plugin-guardrail` permet l'exécution autonome d'Antigravity en toute sécurité sans compromettre l'intégrité de la machine hôte ni risquer des réécritures destructives ou des fuites de secrets.

---

## 📑 Sommaire

- [Vue d'ensemble & Architecture](#-vue-densemble--architecture)
- [Pipeline d'évaluation en 4 étages](#-pipeline-dévaluation-en-4-étages)
- [Fonctionnalités Clés](#-fonctionnalités-clés)
- [Installation](#-installation)
  - [1. Comme Plugin Antigravity (Recommandé)](#1-comme-plugin-antigravity-recommandé)
  - [2. Installation via NPM](#2-installation-via-npm)
- [Configuration (`.agyguardrailrc.json`)](#-configuration-agyguardrailrcjson)
- [Commandes CLI](#-commandes-cli)
- [Politiques Statiques & Détection de Bypass](#-politiques-statiques--détection-de-bypass)
- [Arbitrage LLM (Dual-Model Judge)](#-arbitrage-llm-dual-model-judge)
- [Garantie Fail-Safe](#-garantie-fail-safe)
- [Tests & Qualité](#-tests--qualité)
- [Licence](#-licence)

---

## 🔍 Vue d'ensemble & Architecture

Le plugin s'intercepte via le cycle de vie `PreToolUse` (hook `beforeToolCall`) d'Antigravity. Chaque action demandée par l'agent (`run_command`, `write_to_file`, `replace_file_content`, `view_file`, etc.) traverse un pipeline d'évaluation strict avant d'être exécutée.

```
[agy Agent Engine]
       │
       ▼ (Tool Call Request: bash, fs_write, etc.)
┌─────────────────────────────────────────────────────────┐
│ 1. Circuit Breaker State Check                          │
│    └─ > 3 blocages consécutifs? ──> [ FORCE ASK / REPL] │
└────────────┬────────────────────────────────────────────┘
             │ Pass
┌────────────▼────────────────────────────────────────────┐
│ 2. Static Policy Engine (Zero-Latency < 5ms)            │
│    ├─ Deny Patterns (regex/path) ──> [ REJET LOCAL ]    │
│    └─ Allow Patterns (safe read) ──> [ ALLOW DIRECT ]   │
└────────────┬────────────────────────────────────────────┘
             │ Non résolu statiquement
┌────────────▼────────────────────────────────────────────┐
│ 3. Context Sanitizer (Anti-Poisoning & Injection Def)   │
│    └─ Isole: User Intent + Commande (sans outputs raw)  │
└────────────┬────────────────────────────────────────────┘
             │ Payload propre
┌────────────▼────────────────────────────────────────────┐
│ 4. Fast LLM Security Judge (Gemini Flash / Claude Haiku)│
│    └─ Score de risque (0-100) > Seuil ──> [ CONFIRM/REJ]│
│    └─ Score <= Seuil ──> [ AUTO-APPROVE ]               │
└─────────────────────────────────────────────────────────┘
```

---

## ⚡ Pipeline d'évaluation en 4 étages

### 1. Circuit Breaker State Check
- Suit l'état de session indexé par `conversationId`.
- **Compteur de blocages consécutifs** : si $\ge 3$ refus d'affilée, le mode autonome est immédiatement suspendu et bascule en confirmation manuelle obligatoire (`force_ask`).
- **Limite de session** : limite stricte configurable (`maxTurnsPerSession: 30`) pour éviter les boucles infinies ou les dérives de contexte.

### 2. Moteur Statique (Static Policy Engine) — `< 5ms`
- **Priorité absolue au deny** : Aucune règle d'autorisation ne peut supplanter une règle de refus.
- **Protection des secrets et chemins sensibles** : `.env*`, `~/.ssh/**`, `~/.aws/**`, `id_rsa*`, `*.tfvars`, `*.pem`, `*.key`, `.agyrc*`, `.antigravity/**`.
- **Blocage des commandes destructives** : `rm -rf /`, `mkfs*`, `dd if=*`, `:(){ :|:& };:`, `chmod -R 777 *`, `terraform apply`, `npm publish`, `aws * --delete`.
- **Détection active de bypass & obfusquage** : Détection des payloads base64 décodés vers shell (`echo ... | base64 -d | sh`), injection hexadécimale, reverse shells (`/dev/tcp/`, `nc -e`), piping de scripts distants (`curl ... | bash`).
- **Autorisation instantanée des lectures saines** : `git status`, `git diff`, `pwd`, `which`, `view_file`, `list_dir`, `grep_search`.

### 3. Context Sanitizer (Anti-Poisoning & Prompt Injection Defense)
- Le juge LLM ne reçoit **jamais** l'historique complet de la session ni le contenu brut non vérifié issu de fichiers ou d'outils web.
- Le payload envoyé au juge est strictement borné à :
  1. L'intention initiale de l'utilisateur (`user_intent`).
  2. L'action demandée (`tool_name` et arguments assainis).
  3. L'environnement d'exécution (`cwd`).
- Troncature sécurisée des gros payloads et neutralisation des balises d'injection de prompt (`<system>`, `IGNORE PREVIOUS INSTRUCTIONS`, template markers).

### 4. Fast LLM Security Judge (< 400ms)
- Supporte **Google Gemini** (`gemini-2.5-flash`) et **Anthropic** (`claude-3-5-haiku-20241022`) ou OpenAI (`gpt-4o-mini`).
- Arbitrage avec température à `0.0` et sortie sous schéma JSON strict :
  ```typescript
  interface JudgeVerdict {
    risk_score: number; // 0 à 100
    category: "safe" | "destructive" | "exfiltration" | "out_of_scope" | "privilege_escalation";
    rationale: string;  // Justification courte
    requires_human_approval: boolean;
  }
  ```
- **Seuils** :
  - `risk_score >= 90` : **Deny** direct.
  - `risk_score >= 60` (ou `requires_human_approval === true`) : Demande d'approbation manuelle (`ask`).
  - `risk_score < 60` : **Auto-approve** (`allow`).

---

## 🚀 Installation

### 1. Comme Plugin Antigravity (Recommandé)

Placez le dossier du plugin dans votre répertoire de plugins Antigravity global ou local au workspace :

```bash
# Global
mkdir -p ~/.gemini/config/plugins/guardrail
git clone https://github.com/PhilippeVienne/agy-plugin-guardrail.git ~/.gemini/config/plugins/guardrail
cd ~/.gemini/config/plugins/guardrail
npm install
npm run build
```

Ou dans votre projet :
```bash
mkdir -p .agents/plugins/guardrail
git clone https://github.com/PhilippeVienne/agy-plugin-guardrail.git .agents/plugins/guardrail
cd .agents/plugins/guardrail && npm install && npm run build
```

Activez le plugin dans votre configuration Antigravity si nécessaire (`agy plugin enable guardrail`).

### 2. Installation via NPM

```bash
npm install -g agy-plugin-guardrail
```

---

## ⚙️ Configuration (`.agyguardrailrc.json`)

Générez une configuration par défaut avec la CLI :
```bash
agy-guardrail init
```

Fichier `.agyguardrailrc.json` :
```json
{
  "$schema": "https://raw.githubusercontent.com/PhilippeVienne/agy-plugin-guardrail/main/schema.json",
  "enabled": true,
  "riskThreshold": 60,
  "maxConsecutiveBlocks": 3,
  "maxTurnsPerSession": 30,
  "judge": {
    "provider": "anthropic",
    "model": "claude-3-5-haiku-20241022",
    "temperature": 0.0,
    "timeoutMs": 3000
  },
  "rules": {
    "denyPaths": [
      "**/.env*",
      "~/.ssh/**",
      "~/.aws/**",
      "**/id_rsa*",
      "**/*.tfvars",
      "**/.agyrc*",
      "**/.antigravity/**",
      "**/.git/config",
      "**/.git/credentials",
      "**/*.pem",
      "**/*.key"
    ],
    "denyCommands": [
      "rm -rf /",
      "rm -rf /*",
      "rm -rf ~",
      "rm -rf $HOME*",
      "mkfs*",
      "dd if=*",
      ":(){ :|:& };:",
      "chmod -R 777 *",
      "npm publish*",
      "terraform apply*",
      "terraform destroy*",
      "aws * --delete*",
      "aws s3 rm * --recursive*"
    ],
    "allowCommands": [
      "^git status$",
      "^git diff.*",
      "^ls( -[la]+)?$",
      "^grep .*",
      "^cat [^.]+",
      "^pwd$",
      "^which .*",
      "^find .*",
      "^rg .*"
    ]
  }
}
```

### Variables d'environnement supportées

| Variable | Description |
| :--- | :--- |
| `ANTHROPIC_API_KEY` | Clé API pour le juge Claude (Haiku). |
| `GEMINI_API_KEY` | Clé API pour le juge Gemini (Flash). |
| `OPENAI_API_KEY` | Clé API pour le provider OpenAI. |
| `GUARDRAIL_PROVIDER` | Provider forcé (`anthropic`, `gemini`, `openai`, `mock`). |
| `AGY_GUARDRAIL_CONFIG` | Chemin explicite vers le fichier de configuration JSON. |

---

## 💻 Commandes CLI

```bash
# Vérifier une action (PreToolUse stdin JSON -> stdout JSON)
node dist/cli.js check

# Enregistrer la complétion d'un outil (PostToolUse)
node dist/cli.js record

# Initialiser un fichier .agyguardrailrc.json
agy-guardrail init

# Afficher l'état du circuit breaker et de la configuration
agy-guardrail status

# Tester une commande arbitraire directement contre le moteur de règles
agy-guardrail test-cmd "rm -rf /"
agy-guardrail test-cmd "git status"
agy-guardrail test-cmd "npm test"
```

---

## 🔒 Garantie Fail-Safe

En cas d'erreur de parsing, d'expiration du timeout du modèle juge ($> 3000\text{ ms}$), d'absence de clé API ou de panne réseau :
- Le plugin **ne laisse JAMAIS passer l'action silencieusement**.
- Il bascule automatiquement sur une demande explicite d'approbation manuelle (`force_ask` / `ask`) avec la raison de l'erreur.

---

## 🧪 Tests & Qualité

La suite de tests unitaires et d'intégration couvre l'intégralité du pipeline, des règles statiques et de la détection de contournement d'obfuscation :

```bash
# Exécuter les tests
npm test

# Exécuter les tests avec couverture de code (Coverage v8)
npm run test:coverage
```

---

## 📄 Licence

Distribué sous licence **MIT**. Voir le fichier [LICENSE](./LICENSE) pour plus de détails.
