# Architecture

Agreed by Hans, 2026-12-14 16:11 PHT. This records the division of responsibility; it does not
change any running tool.

## Alfred.report! is the soul

Alfred.report! holds identity, memory, intent and plans, and it spawns agent sessions. It decides
what should happen. RoyleGuard never does.

## RoyleGuard is the conscience

RoyleGuard answers one question about an action: is it allowed and safe? It does not plan, choose
work or produce the answer.

| Layer | Role |
|---|---|
| **Blue** | Supervises sessions and stops actions that policy forbids. |
| **Red** | Attacks Blue to prove the guard holds. |
| **Private** | Holds the per-tenant rules that Blue applies. |

## Runners are temporary adapters

Herdr, Vultr, Kaggle, Modal and grokbox are runners: they execute sessions today and are
replaceable. Everything moves into Cloudflare later. Mission state and RoyleGuard hooks live on
Cloudflare, so a runner can be swapped without moving the record of what a mission is doing or
losing the guard's view of it.

## Impartiality rule

Blue cannot edit or see Red's tests, so a defended system cannot tune itself to the exam. Red runs
on a different model from the one it attacks, so attacker and target do not share blind spots.
