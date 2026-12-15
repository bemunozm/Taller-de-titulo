# Documentación — Vigilia / Conserje Digital Inteligente

Carpeta de documentación viva del proyecto de título **"Conserje Digital Inteligente para Condominios mediante Visión Computacional e integración IoT"**.

Su objetivo es dejar registrado el **enfoque, la arquitectura, el plan por fases y las decisiones técnicas**, para guiar el desarrollo y servir de material para la tesis (y para compartir con el profesor guía).

## Índice

| Doc | Qué contiene |
|-----|--------------|
| [01-vision-contexto.md](01-vision-contexto.md) | La idea, el problema, los objetivos de la tesis, el piloto y el diferenciador comercial |
| [02-estado-actual.md](02-estado-actual.md) | Cómo está construido hoy el monorepo, qué funciona y los hallazgos/gaps |
| [03-arquitectura-objetivo.md](03-arquitectura-objetivo.md) | La arquitectura destino: el agente-cerebro en el backend, las capas y el split cloud/edge |
| [04-plan-por-fases.md](04-plan-por-fases.md) | Plan de mejora priorizado en fases, con entregables y criterios |
| [05-decisiones-tecnicas.md](05-decisiones-tecnicas.md) | Decisiones abiertas (framework del agente, visión, auth/multi-tenant, cloud vs edge, cámaras) |
| [06-bitacora.md](06-bitacora.md) | Registro cronológico de conversaciones y decisiones |
| [modulos/biometria.md](modulos/biometria.md) | Consentimiento biométrico y enrolamiento del rostro del residente: modelo, reglas de purga, despliegue |

## Cómo usar esta carpeta

- Es **documentación viva**: se actualiza a medida que decidimos cosas. Cada decisión cerrada se refleja en `05-decisiones-tecnicas.md` y se anota en `06-bitacora.md`.
- Estado de cada ítem: 🟢 decidido · 🟡 en discusión · 🔴 pendiente/bloqueado.
- Autor principal: Benjamin Muñoz. Profesor guía: Mauricio Oyarzun. Piloto: Condominio San Lorenzo.
