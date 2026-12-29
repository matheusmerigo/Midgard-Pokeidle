<img src="https://capsule-render.vercel.app/api?type=waving&height=110&section=header&color=0:070707,50:18181b,100:070707" width="100%" alt="Midgard Banner" />

<div align="center">

<img src="./.github/assets/avatar.png" width="88" height="88" alt="Midgard" />

# Midgard

Hub desktop multi-conta para **PokeIdle** com baixo consumo de CPU/GPU, sessões isoladas e integração nativa com **Twitch** e **Kick**.

[![Release](https://img.shields.io/github/v/release/matheusmerigo/Midgard-Pokeidle?style=for-the-badge&logo=github&logoColor=white&label=Release&labelColor=0e0e0e&color=10b981)](https://github.com/matheusmerigo/Midgard-Pokeidle/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/matheusmerigo/Midgard-Pokeidle/total?style=for-the-badge&logo=windows&logoColor=white&label=Downloads&labelColor=0e0e0e&color=0ea5e9)](https://github.com/matheusmerigo/Midgard-Pokeidle/releases)
[![Licença](https://img.shields.io/github/license/matheusmerigo/Midgard-Pokeidle?style=for-the-badge&logo=opensourceinitiative&logoColor=white&label=Licença&labelColor=0e0e0e&color=262626)](./LICENSE)
[![Atualizado](https://img.shields.io/github/last-commit/matheusmerigo/Midgard-Pokeidle?style=for-the-badge&logo=git&logoColor=white&label=Atualizado&labelColor=0e0e0e&color=262626)](https://github.com/matheusmerigo/Midgard-Pokeidle/commits/main)

[Baixar Instalador](https://github.com/matheusmerigo/Midgard-Pokeidle/releases/latest) · [Changelog](./CHANGELOG.md) · [Reportar Bug](https://github.com/matheusmerigo/Midgard-Pokeidle/issues/new)

</div>

---

## Download

| Plataforma | Pacote | Versão alvo | Link |
| --- | --- | --- | --- |
| Windows x64 | Instalador (`.exe`) | `v0.2.0` | [Última Release](https://github.com/matheusmerigo/Midgard-Pokeidle/releases/latest) |

> [!NOTE]
> Como o executável ainda não possui certificado pago, o **Windows SmartScreen** pode exibir um aviso na primeira execução. Clique em <kbd>Mais informações</kbd> → <kbd>Executar assim mesmo</kbd>.

<details>
<summary><strong>Como verificar a integridade do instalador (SHA-256)</strong></summary>

No PowerShell, rode o comando abaixo na pasta do arquivo baixado e compare com o hash publicado na página da release:

```powershell
Get-FileHash .\Midgard-Setup-*.exe -Algorithm SHA256
```

</details>

---

## Recursos

| Recurso | Descrição |
| --- | --- |
| **Sessões Isoladas** | Cookies, logins, extensões e configurações independentes por conta. |
| **Modo Eco** | Limita FPS em segundo plano (`30 FPS` visível / `15 FPS` oculto) com snapshots automáticos sem pausar o jogo. |
| **Stream Hub** | Conexões Twitch e Kick separadas, reordenação por arrastar e soltar e modos **Recomendados** / **Salvos**. |
| **Bônus Automático** | Lê saldo e resgata **+15% XP**, **Captura** e **Shiny Boost** respeitando reserva mínima e fechando a gaveta da Kick com <kbd>Esc</kbd>. |
| **Workspace** | Layout em Grade ou Foco com zoom independente, grupos e menu rápido na bandeja do sistema. |
| **Estabilidade** | Memory Guard, reconexão automática e limpeza de cache preservando seus logins. |

> [!TIP]
> Configure a **Reserva mínima** na aba de Conexões para impedir que o resgate automático gaste pontos abaixo do limite definido.

---

## Fluxo do Hub

```mermaid
flowchart LR
  G["Contas PokeIdle (Sessões Isoladas)"] -->|"Monitora bônus ativo"| B["Renovação Automática"]
  S["Stream Hub (Twitch / Kick)"] -->|"Lê saldo de pontos"| B
  B -->|"Resgata +15% XP / Captura / Shiny"| S
  G -->|"Sem foco / Minimizado"| E["Modo Eco (Snapshot + 15 FPS)"]
```

---

<details>
<summary><strong>Novidades da v0.2.0</strong></summary>

- Renovação automática de bônus (Twitch e Kick) com reserva mínima configurável e ícones oficiais do PokeIdle.
- Novo painel de Conexões com Twitch/Kick separados, drag-and-drop e listas **Recomendados** / **Salvos**.
- Tema escuro refinado, degradê sutil de foco e transições leves.
- Correções de estabilidade no ciclo de vida, Modo Eco e isolamento de sessões.

</details>

<details>
<summary><strong>Versões anteriores</strong></summary>

Consulte o histórico completo de mudanças em [CHANGELOG.md](./CHANGELOG.md).

</details>

---

<div align="center">

Distribuído sob a licença [MIT](./LICENSE) · [Abrir Issue](https://github.com/matheusmerigo/Midgard-Pokeidle/issues)

</div>

<img src="https://capsule-render.vercel.app/api?type=waving&height=80&section=footer&color=0:070707,50:18181b,100:070707" width="100%" alt="Midgard Footer" />