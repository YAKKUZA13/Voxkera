# Guidance for coding agents working on Voxkera AI-native Authoring

Always begin with [00_AGENT_START_HERE.md](00_AGENT_START_HERE.md) and [README.md](README.md). Treat this directory as an implementation SPEC pack, **not as committed runtime implementation**. Check the repository's actual HEAD and run tests before touching code.

Principles: maintain CharacterRecipeV1 and Building RecipeV3 backward compatibility, use exported engine APIs, keep runtime/gameplay separated, do not invent supported schema fields, don't report renderer/visual validation without screenshots, protect resource budgets, keep provenance clear. For current assignment use [17_AGENT_WORK_ORDERS.md](17_AGENT_WORK_ORDERS.md).

Proposed implementation is staged: E0 audit → E1 Skill → E2 tooling → E3 Studio → E4 Scenes → E5 geometry RFC → E6 streaming benchmark. Later work is never prerequisite for honest first end-to-end demo.
