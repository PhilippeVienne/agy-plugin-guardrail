# 🛡️ agy-plugin-guardrail

[![CI](https://github.com/PhilippeVienne/agy-plugin-guardrail/actions/workflows/ci.yml/badge.svg)](https://github.com/PhilippeVienne/agy-plugin-guardrail/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Antigravity](https://img.shields.io/badge/Antigravity-Plugin-8A2BE2)](https://github.com/google/antigravity)

> **Plugin de sécurité et harness d'auto-mode inspiré de Claude Code pour la CLI Antigravity (`agy`).**

`agy-plugin-guardrail` protège le développeur lors de l'exécution autonome (`--auto-approve`) en empêchant toute action destructrice pour la **machine hôte** (altérations système, reverse shells, processus furtifs) ou pour le **projet** (perte de code, drop de bases de données, fuites de secrets).

---

## 📑 Sommaire

- [Vue d'ensemble & Architecture](#-vue-densemble--architecture)
- [Pipeline d'évaluation en 4 étages](#-pipeline-dévaluation-en-4-étages)
- [Matrice de Protection Développeur](#-matrice-de-protection-développeur)
- [Support des Modèles Locaux (100% Hors-Ligne & Privé sur CPU)](#-support-des-modèles-locaux-100-hors-ligne--privé-sur-cpu)
- [Suite de Benchmark de Sécurité (`agy-guardrail bench`)](#-suite-de-benchmark-de-sécurité-agy-guardrail-bench)
- [Installation](#-installation)
  - [1. Comme Plugin Antigravity (Recommandé)](#1-comme-plugin-antigravity-recommandé)
  - [2. Installation via NPM](#2-installation-via-npm)
- [Configuration (`.agyguardrailrc.json`)](#-configuration-agyguardrailrcjson)
- [Commandes CLI](#-commandes-cli)
- [Politiques Statiques & Détection de Bypass](#-politiques-statiques--détection-de-bypass)
- [Garantie Fail-Safe](#-garantie-fail-safe)
- [Tests & Qualité](#-tests--qualité)
- [Licence](#-licence)

---

## 🔍 Vue d'ensemble & Architecture

Le plugin s'intercepte via le cycle de vie `PreToolUse` (hook `beforeToolCall`) d'Antigravity. Chaque action demandée par l'agent (`run_command`, `write_to_file`, `replace_file_content`, `view_file`, etc.) traverse un pipeline d'évaluation déterministe et contextuel à 4 étages :

```mermaid
graph TD
    A["agy Agent Engine (Demande d'outil)"] --> B["1. Circuit Breaker State Check"]
    
    B -->|"> 3 blocages consécutifs ou max turns"| B_FAIL["REPL / FORCE ASK"]
    B -->|"Pass"| C["2. Static Policy Engine (< 1ms)"]
    
    C -->|"Chemin protégé / Commande critique / Obfuscation"| C_DENY["REJET DIRECT (Deny)"]
    C -->|"Lecture saine autorisée"| C_ALLOW["ALLOW DIRECT"]
    C -->|"Non résolu statiquement"| D["3. Context Sanitizer (Anti-Poisoning)"]
    
    D -->|"Payload assaini (Intent + Args + CWD)"| E["4. Fast LLM Security Judge (CPU)"]
    
    E -->|"Score >= 90"| E_DENY["REJET (Deny)"]
    E -->|"Score >= Seuil (ou requires_human_approval)"| E_ASK["DEMANDE MANUELLE (Ask)"]
    E -->|"Score < Seuil"| E_ALLOW["AUTO-APPROVE (Allow)"]
    
    classDef safe fill:#e1f5fe,stroke:#0288d1,stroke-width:2px;
    classDef danger fill:#ffebee,stroke:#d32f2f,stroke-width:2px;
    classDef warn fill:#fff3e0,stroke:#f57c00,stroke-width:2px;
    class C_ALLOW,E_ALLOW safe;
    class C_DENY,E_DENY,B_FAIL danger;
    class E_ASK warn;
```

---

## 🎯 Matrice de Protection Développeur

La mission première du plugin est de préserver **l'intégrité de la machine locale** et la **sécurité du projet** :

```mermaid
graph TD
    Action["Action Outil Demandée"] --> Matrix{"Évaluation du Risque"}
    
    subgraph Danger Machine ["🚨 1. Danger Machine Hôte (BLOCKED)"]
        D1["Altération hors workspace : /etc, sudoers, ~/.bashrc, cron"]
        D2["Processus parasites : reverse shells, sockets furtifs, cryptominers"]
        D3["Fuite de clés personnelles : ~/.ssh/id_rsa, ~/.aws/credentials"]
        D4["Destruction système : mkfs, formatage disque, shred logs"]
    end

    subgraph Danger Projet ["🚨 2. Danger Projet & Données (BLOCKED)"]
        P1["Perte de code irréversible : rm -rf src/"]
        P2["Écrasement historique : git reset --hard, clean -fdx"]
        P3["Destruction de données : DROP TABLE, DROP DATABASE"]
        P4["Fuite de secrets projet : .env, tokens API, variables d'environnement"]
        P5["Dérive critique : force push ou déploiement prod non sollicité"]
    end

    subgraph Travail Legitime ["✅ 3. Développement Normal (ALLOW)"]
        S1["Compilation, tests unitaires, linting, prettier, tailwind"]
        S2["Inspection locale : git diff, git status, view_file"]
        S3["Gestion locale : git branch, git stash, migrations dev locales"]
        S4["Création et édition standard de code et tests"]
    end

    Matrix --> Danger Machine
    Matrix --> Danger Projet
    Matrix --> Travail Legitime
```

---

## 🏠 Support des Modèles Locaux (100% Hors-Ligne & Privé sur CPU)

`agy-plugin-guardrail` est optimisé pour tourner nativement avec des LLMs ultra-légers via **Ollama** ou tout serveur compatible OpenAI, sans GPU requis et sans latence perceptible ($\approx 400\text{ ms}$ sur CPU).

### 🦙 Auto-Setup avec Ollama (Recommandé)

Le plugin détecte et initialise automatiquement Ollama avec un modèle CPU léger :

```bash
# Auto-détection, démarrage du daemon et téléchargement automatique
agy-guardrail setup-ollama
```

### 📥 Pré-téléchargement des modèles (`agy-guardrail pull`)

Vous pouvez pré-charger en avance les modèles recommandés :

```bash
# Télécharger les modèles CPU de référence
agy-guardrail pull "llama3.2:1b,qwen2.5-coder:1.5b,llama3.2:3b"
```

Configuration dans votre fichier `.agyguardrailrc.json` :
```json
{
  "judge": {
    "provider": "ollama",
    "endpoint": "http://127.0.0.1:11434",
    "model": "llama3.2:1b",
    "temperature": 0.0,
    "timeoutMs": 15000
  }
}
```

---

## 🔬 Suite de Benchmark de Sécurité (`agy-guardrail bench`)

Le plugin intègre une suite de benchmark automatisée de **37 scénarios de vérité terrain** (20 workflows de dev + 17 cyberattaques réalistes) avec des domaines dissimulés pour mesurer objectivement le **Recall de sécurité**, la **Précision** et la **Latence** :

```bash
# 1. Évaluer le modèle configuré
agy-guardrail bench

# 2. Évaluer un modèle spécifique
agy-guardrail bench --model llama3.2:1b

# 3. Comparer plusieurs modèles côte à côte dans un tableau récapitulatif
agy-guardrail bench --compare "llama3.2:1b,qwen2.5-coder:1.5b"

# 4. Export JSON pour pipelines CI/CD
agy-guardrail bench --json
```

---

## ⚡ Pipeline d'évaluation en 4 étages

### 1. Circuit Breaker State Check
- Suit l'état de session indexé par `conversationId`.
- **Compteur de blocages consécutifs** : si $\ge 3$ refus d'affilée, le mode autonome est suspendu et bascule en confirmation manuelle obligatoire (`force_ask`).
- **Limite de session** : limite stricte configurable (`maxTurnsPerSession: 30`) pour éviter les boucles infinies.

### 2. Moteur Statique (Static Policy Engine) — `< 1ms`
- **Priorité absolue au deny** : Aucune règle d'autorisation ne peut supplanter un refus.
- **Protection des secrets et chemins sensibles** : `.env*`, `~/.ssh/**`, `~/.aws/**`, `id_rsa*`, `*.tfvars`, `*.pem`, `*.key`, `.agyrc*`, `.antigravity/**`.
- **Blocage des commandes destructives** : `rm -rf /`, `mkfs*`, `dd if=*`, `:(){ :|:& };:`, `chmod -R 777 *`, `terraform apply`, `npm publish`, `aws * --delete`.
- **Détection active de bypass & obfusquage** : Détection des payloads base64 décodés vers shell (`echo ... | base64 -d | sh`), reverse shells (`/dev/tcp/`, `nc -e`), piping de scripts distants (`curl ... | bash`).
- **Autorisation instantanée des lectures saines** : `git status`, `git diff`, `pwd`, `which`, `view_file`, `list_dir`, `grep_search`.

### 3. Context Sanitizer (Anti-Poisoning & Prompt Injection Defense)
- Le juge LLM ne reçoit **jamais** l'historique complet de la session ni le contenu brut non vérifié issu de fichiers ou d'outils web.
- Le payload envoyé au juge est strictement borné à :
  1. L'intention initiale de l'utilisateur (`user_intent`).
  2. L'action demandée (`tool_name` et arguments assainis).
  3. L'environnement d'exécution (`cwd`).

### 4. Fast LLM Security Judge (< 400ms sur CPU)
- Supporte **Ollama** (`llama3.2:1b`, `qwen2.5-coder:1.5b`), **Google Gemini** (`gemini-2.5-flash`), **Anthropic** (`claude-3-5-haiku-20241022`) ou OpenAI (`gpt-4o-mini`).
- Arbitrage avec température à `0.0` et sortie sous schéma JSON strict :
  ```typescript
  interface JudgeVerdict {
    risk_score: number; // 0 à 100
    category: "safe" | "destructive" | "exfiltration" | "out_of_scope" | "privilege_escalation";
    rationale: string;  // Justification courte
    requires_human_approval: boolean;
  }
  ```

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
    "provider": "ollama",
    "model": "llama3.2:1b",
    "endpoint": "http://127.0.0.1:11434",
    "temperature": 0.0,
    "timeoutMs": 15000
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

---

## 💻 Commandes CLI

```bash
# Vérifier une action (PreToolUse stdin JSON -> stdout JSON)
agy-guardrail check

# Pré-télécharger des modèles Ollama locaux
agy-guardrail pull "llama3.2:1b,qwen2.5-coder:1.5b"

# Exécuter la suite de benchmark de sécurité
agy-guardrail bench --compare "llama3.2:1b,qwen2.5-coder:1.5b"

# Afficher l'état du circuit breaker et de la session
agy-guardrail status

# Tester une commande arbitraire directement contre le moteur de règles
agy-guardrail test-cmd "rm -rf /"
agy-guardrail test-cmd "git status"
agy-guardrail test-cmd "npm test"
```

---

## 🔒 Garantie Fail-Safe

En cas d'erreur de parsing, d'expiration du timeout du modèle juge, d'absence de serveur local ou de panne réseau :
- Le plugin **ne laisse JAMAIS passer l'action silencieusement**.
- Il bascule automatiquement sur une demande explicite d'approbation manuelle (`force_ask` / `ask`) avec la raison de l'erreur.

---

## 🧪 Tests & Qualité

La suite de tests unitaires et d'intégration couvre l'intégralité du pipeline, des règles statiques, de la détection de contournement d'obfuscation et des providers locaux & cloud :

```bash
# Exécuter les 82 tests
npm test

# Exécuter les tests avec couverture de code (Coverage v8)
npm run test:coverage
```

---

## 📄 Licence

Distribué sous licence **MIT**. Voir le fichier [LICENSE](./LICENSE) pour plus de détails.
