# 📂 Example plans

Real plans in the plan format ([docs/format.md](../docs/format.md)), one folder per plan and
language. Every folder holds:

- `tasks.yaml` — the plan, ready to upload in the app (**Options → Upload a YAML**) or to check with
  `node server.mjs check tasks.yaml` (the command line of the API);
- `prompt.docx` — the Word document the app generates for that plan: what an assistant (Claude,
  ChatGPT, Gemini…) receives to write or change it (`npm run docs` makes them again).

The same plans exist in Spanish (`es/`), English (`en/`) and Portuguese (`pt/`): the translations
keep the structure, the keys and the uids of the Spanish plan.

| Plan | Spanish | English | Portuguese | What it shows |
|---|---|---|---|---|
| Launch of the recipe app | [`es/lanzamiento-app`](es/lanzamiento-app/) | [`en/app-launch`](en/app-launch/) | [`pt/lancamento-app`](pt/lancamento-app/) | a launch date with phases on iOS and Android |
| Prepare the neighbourhood fair | [`es/entrega-en-partes`](es/entrega-en-partes/) | [`en/delivery-in-parts`](en/delivery-in-parts/) | [`pt/entrega-em-partes`](pt/entrega-em-partes/) | a plan delivered in parts (`plan.part1.yaml`, `plan.part2.yaml`) and the same plan in one file |
| Juan Pablo's year | [`es/demo-juan-pablo`](es/demo-juan-pablo/) | [`en/demo-juan-pablo`](en/demo-juan-pablo/) | [`pt/demo-juan-pablo`](pt/demo-juan-pablo/) | a demonstration plan of a whole year |
| Feature tour | [`es/recorrido-funciones`](es/recorrido-funciones/) | [`en/feature-tour`](en/feature-tour/) | [`pt/tour-de-recursos`](pt/tour-de-recursos/) | every part of the format in one small plan |
| Kitchen renovation | [`es/remodelacion-cocina`](es/remodelacion-cocina/) | [`en/kitchen-renovation`](en/kitchen-renovation/) | [`pt/reforma-cozinha`](pt/reforma-cozinha/) | works, purchases and life at home, with tabs |
| Master's degree in the United Kingdom | [`es/postulacion-magister`](es/postulacion-magister/) | [`en/masters-application`](en/masters-application/) | [`pt/candidatura-mestrado`](pt/candidatura-mestrado/) | an application with deadlines and a grant |
| Pack up the house | [`es/cajas-mudanza`](es/cajas-mudanza/) | [`en/moving-boxes`](en/moving-boxes/) | [`pt/caixas-mudanca`](pt/caixas-mudanca/) | groups inside groups (boxes and sub-boxes) |
| Moving to Valdivia | [`es/mudanza`](es/mudanza/) | [`en/moving-house`](en/moving-house/) | [`pt/mudanca`](pt/mudanca/) | a family move: home, school, work, paperwork |
| Open Data Day | [`es/organizar-conferencia`](es/organizar-conferencia/) | [`en/organising-a-conference`](en/organising-a-conference/) | [`pt/organizar-conferencia`](pt/organizar-conferencia/) | a one-day conference for 250 people |
| Rehearsal season in the community hall | [`es/bloqueo-sala`](es/bloqueo-sala/) | [`en/room-blocking`](en/room-blocking/) | [`pt/bloqueio-sala`](pt/bloqueio-sala/) | a blocking event and an exclusive group: two rehearsals that never share the hall |
| Save the money and enrol | [`es/ahorro-matricula`](es/ahorro-matricula/) | [`en/saving-for-tuition`](en/saving-for-tuition/) | [`pt/poupanca-matricula`](pt/poupanca-matricula/) | available, reserved and expected money, a confirmed payment, partial requirements |
| Tour the south on holiday | [`es/viaje-rutas`](es/viaje-rutas/) | [`en/trip-routes`](en/trip-routes/) | [`pt/viagem-rotas`](pt/viagem-rotas/) | a decision with several routes, a discarded option and a destination common to the chosen ones |
| Sort out the household papers | [`es/actualizar-sin-borrar`](es/actualizar-sin-borrar/) | [`en/update-without-deleting`](en/update-without-deleting/) | [`pt/atualizar-sem-apagar`](pt/atualizar-sem-apagar/) | `update.yaml` changes the plan without deleting what it does not mention |
| Take up walking again and get the driving licence | [`es/meta-caminar`](es/meta-caminar/) | [`en/walking-goal`](en/walking-goal/) | [`pt/meta-caminhada`](pt/meta-caminhada/) | a routine «5 of 7 days a week», a moved exception, a retry loop and business days |
| La marea inversa | [`es/la-marea-inversa`](es/la-marea-inversa/) | — | — | a large fictional stage production (about 1,500 steps), Spanish only and without a Word document |
