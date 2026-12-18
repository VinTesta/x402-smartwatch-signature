# Artigo em LaTeX

Fonte única do artigo, no formato IEEE (classe `IEEEtran`, modelo de conferência, duas colunas, A4).
Compilar com pdfLaTeX + BibTeX (padrão do Overleaf; o `IEEEtran` já vem no TeX Live e no Overleaf).

| Arquivo | Conteúdo |
|---|---|
| `main.tex` | Texto do artigo |
| `referencias.bib` | Referências no estilo `IEEEtran.bst` (numeradas pela ordem de citação); o bloco `@IEEEtranBSTCTL` troca "[Online]. Available:" por "Disponível em:" |
| `tabelas/*.tex` | Uma tabela por arquivo, incluída com `\input{}`; as largas usam `table*` (ocupam as duas colunas) |
| `figuras/` | Fotos da tela do relógio na geração da chave e no pagamento x402 de 2026-12-17 (`chave-*.png`, `pagamento-*.png`); figuras em TikZ: `arquitetura.tex` (arquitetura do sistema) e `sequencia.tex` (sequência de mensagens), incluídas por `*-figura.tex` |

## Compilar localmente

Precisa do TeX Live com o pacote de português do babel:

```sh
sudo apt install texlive-lang-portuguese latexmk
cd article/overleaf && latexmk -pdf main.tex   # gera main.pdf
latexmk -c                                     # limpa os arquivos auxiliares
```

O `main.pdf` é versionado. O hook `.githooks/pre-commit` recompila o artigo a cada commit e inclui
o PDF atualizado; ative uma vez por clone com `git config core.hooksPath .githooks`
(`git commit --no-verify` pula a compilação).

No VS Code, a extensão LaTeX Workshop (`James-Yu.latex-workshop`) compila ao salvar e mostra o
PDF numa aba ao lado.

## Overleaf

Overleaf → New Project → Upload Project → enviar o `.zip` desta pasta (compilador pdfLaTeX).
