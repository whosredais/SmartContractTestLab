# SmartContractTestLab

Benchmark défensif de modèles de langage sur des contrats Solidity. Le projet compare la détection, la famille signalée, la localisation du défaut et les conseils de correction. Le volet du cahier des charges qui prévoit la génération et l’exécution automatique d’exploits reste hors périmètre de cette livraison.

## Ouvrir la démonstration

Prérequis sur Windows : Docker Desktop avec le moteur Linux et Python 3.10+. Les commandes ci-dessous s’exécutent dans le dossier du projet depuis CMD ou PowerShell.

```cmd
python fetch_corpus.py
docker compose up -d --build --wait
```

Ouvrir http://127.0.0.1:8765 pour le tableau de bord et http://127.0.0.1:8765/docs pour la documentation FastAPI. PostgreSQL reste sur le réseau Docker. Cette configuration est destinée à une démonstration locale.

## Auditer ton propre contrat

Dans l’onglet **Audit**, colle le code ou utilise **Import .sol**. Tu peux aussi déposer un fichier sur l’éditeur ou utiliser **Load example**. Le fichier doit être en UTF-8 et contenir au maximum 8 000 caractères et 300 lignes. Choisis les modèles installés dans Ollama, puis clique sur **Run audit**.

Les cartes affichent chaque avis, son explication, sa correction proposée et sa durée. **Flagged lines by model** affiche un panneau de code par modèle interrogé. Clique sur **Line N** pour accéder au passage surligné dans le panneau de ce modèle. La comparaison tient compte des avis valides et indique le nombre de modèles qui ont répondu. Ce mode analyse le texte soumis. Il ne résout pas les imports et ne calcule pas de score en l’absence de corrigé de référence.

Les modèles locaux répondent l’un après l’autre. Sur CPU, une réponse peut prendre plusieurs minutes. Une requête qui dépasse 300 secondes apparaît comme **Timed out**. Décoche les modèles déjà terminés si tu souhaites refaire une analyse ciblée.

Le code soumis et les réponses sont conservés localement dans PostgreSQL. **History** permet de rouvrir les 50 derniers audits. **Export JSON** enregistre le code, le détail des avis et leurs statuts après analyse.

Pour un modèle qui signale un problème, **Generate fix** lui demande une proposition de correction. **View proposed fix** affiche le code d’origine et la version proposée côte à côte, avec les lignes supprimées et ajoutées. Utilise **Copy code** ou **Download .sol** pour récupérer la proposition. Elle est conservée dans l’historique, où tu peux la relire avant de la compiler et de la tester.

Les requêtes Ollama de l’application locale passent à tour de rôle. Pour les audits personnels et les propositions de correction, Ollama libère la mémoire du modèle après la réponse. Si un modèle dépasse le délai de l’audit ou si sa réponse échoue, **Retry model** relance seulement ce modèle sur le même fichier depuis son résultat.

Dans **Benchmark**, sélectionne une campagne pour lire les scores, comparer les familles et exporter les essais. Chaque tentative est enregistrée à son arrivée. Les résultats sont conservés lorsque les conteneurs s’arrêtent avec `docker compose stop`.

## Vérifier la compilation des témoins

La compilation Foundry porte sur les cinq fichiers Solidity de `corpus/controls`. Construire l’image une fois si `sctl-foundry:local` est absente. Le contrôle fonctionne ensuite hors ligne.

```cmd
docker build -f Dockerfile -t sctl-foundry:local .
python check_controls.py
```

## Visualiser dans Metabase

Avec FastAPI et PostgreSQL démarrés, ces commandes préparent le tableau de bord Metabase sur la même base de résultats. La première initialisation peut prendre quelques minutes.

```cmd
docker compose -f compose.metabase.yaml up -d
python setup_metabase.py
```

Le script affiche l’adresse du tableau de bord. Le fichier local `.metabase-demo.json` contient l’identifiant de la démo. Garde ce fichier sur la machine. Metabase interroge PostgreSQL avec un rôle limité à la lecture et affiche la dernière campagne terminée, ou la campagne récente pendant la première exécution. Les cartes présentent le classement des modèles, les bonnes catégories par famille et les erreurs.

## Lancer des modèles locaux sans clé API

Après le démarrage de Compose, créer le conteneur Ollama sur le réseau du projet. Si `sctl-ollama` existe déjà sur ce PC, démarrer ce conteneur au lieu de le recréer.

```cmd
docker run -d --name sctl-ollama --network sctl-audit_default --network-alias ollama --volume sctl-models:/root/.ollama ollama/ollama@sha256:37ef34d78a6f4563a11cbbb336bbaa75f01eb19671d639973f98baa58f11a5ed
docker exec sctl-ollama ollama pull qwen2.5-coder:1.5b
docker exec sctl-ollama ollama pull smollm2:1.7b
docker exec sctl-ollama ollama pull granite3.3:2b
docker compose exec api python auditbench.py --provider ollama --models qwen2.5-coder:1.5b smollm2:1.7b granite3.3:2b
```

Les trois modèles totalisent environ 4,3 Go à télécharger. Les appels d’inférence sont locaux. Sur CPU, le temps dépend de la machine. Pour un contrôle rapide avec un seul modèle et deux cas (un cas positif et un témoin), ajouter `--limit 2` et ne passer qu’un identifiant après `--models`. Lancer le corpus complet sans `--limit` pour le rapport principal. `--repeats 3` ajoute trois passages par cas si le temps le permet.

Fiches des modèles : [Qwen 2.5 Coder 1.5B](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct), [SmolLM2 1.7B](https://huggingface.co/HuggingFaceTB/SmolLM2-1.7B-Instruct) et [Granite 3.3 2B](https://huggingface.co/ibm-granite/granite-3.3-2b-instruct).

Une fois les modèles téléchargés, le formulaire du tableau de bord peut aussi démarrer une campagne locale. FastAPI renvoie alors l’identifiant et traite la campagne en arrière-plan. Le formulaire propose le corpus complet ou un contrôle rapide de deux cas.

## Autre fournisseur : API Groq

Groq est optionnel. Vérifier que le projet Groq est sur le plan gratuit avant d’ajouter `--free-plan`. La commande demande la clé via une invite masquée si aucune variable n’a été injectée dans le conteneur. Les modèles accessibles dépendent du compte et de la date. Les limites de débit font l’objet de reprises bornées. Garder la clé uniquement dans ton terminal.

```cmd
docker compose exec api python auditbench.py --provider groq --free-plan --models qwen/qwen3.8-27b openai/gpt-oss-20b openai/gpt-oss-120b --concurrency 3
```

Documentation du fournisseur : [modèles](https://console.groq.com/docs/models), [limites](https://console.groq.com/docs/rate-limits) et [format JSON](https://console.groq.com/docs/structured-outputs).

## Exporter les résultats

Recopier l’identifiant affiché après `Campaign:` dans la commande suivante :

```cmd
python export_report.py IDENTIFIANT_DE_CAMPAGNE
```

Le dossier `deliverables` reçoit `rapport.html` et `resultats.json`. Le rapport HTML est autonome et imprimable depuis le navigateur. Pour partager le code dans un dépôt, la version à remettre inclut les fichiers Python, Compose, le tableau de bord, le manifeste, les témoins et les exports. Le dossier `corpus/cache` est téléchargé depuis la source d’origine, car les contrats conservent leurs licences originales. `fetch_corpus.py` contrôle l’empreinte de chaque fichier. Le fichier JSON des résultats contient les conseils produits par les modèles, pas la clé API.

Pour charger les mesures fournies dans une installation neuve, démarrer Compose puis importer la campagne terminée. Depuis CMD :

```cmd
docker compose exec -T api python restore_results.py < deliverables\resultats.json
```

Dans PowerShell, utiliser `Get-Content -Raw -Encoding UTF8 deliverables\resultats.json | docker compose exec -T api python restore_results.py`. Actualiser ensuite le tableau de bord. L’import est transactionnel et ignore une réimportation identique.

## Architecture et méthode

```mermaid
flowchart LR
    A[Corpus et manifest] --> B[Orchestrateur Python]
    B --> C[Ollama ou Groq]
    C --> D[Validation du JSON]
    D --> E[(PostgreSQL)]
    E --> F[FastAPI]
    F --> G[Tableau de bord et exports]
```

Le corpus contient 15 contrats annotés de [SmartBugs Curated](https://github.com/smartbugs/smartbugs-curated), répartis dans cinq familles, et cinq témoins synthétiques. `corpus/manifest.json` documente la provenance, la version du dataset, la famille attendue, les lignes annotées et les empreintes. La sélection prend trois cas par famille parmi des contrats courts monofamille sans import apparent. Elle est déterministe par ordre croissant du SHA-256 du chemin amont. Les modèles reçoivent uniquement le code numéroté après neutralisation des commentaires. Le label, le nom de fichier et les annotations restent côté évaluation.

Le programme valide cinq champs : `vulnerable`, `category`, `lines`, `explanation` et `recommendation`. Il calcule les vrais et faux positifs et négatifs sur les réponses valides. Le rappel global, le rappel de catégorie et le rappel de ligne sont rapportés à l’ensemble des cas positifs essayés, y compris ceux en erreur. Le rappel de ligne exige la bonne famille et au moins une ligne en commun avec l’annotation. Un tiret indique une métrique sans dénominateur. La base garde les erreurs et les durées.

La qualité des conseils est examinée à partir d’exemples dans le rapport. Ce corpus public de taille limitée peut être connu des modèles. Le résultat sert à comparer les modèles sur ces cas précis. Pour refaire une expérience, conserver la même campagne, le même corpus, les identifiants de modèles et les paramètres d’inférence.
