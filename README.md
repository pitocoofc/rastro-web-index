# Rastro Web Index

Crawler de páginas web para motor de busca. Percorre sites a partir de sementes, segue links internos e externos, respeita `robots.txt`, extrai título, descrição, palavras-chave, cabeçalhos, texto, links e metadados, e grava tudo em arquivos JSONL de até 50 MB.

## Estrutura

- `crawler.mjs` — crawler (Node.js 18+, sem dependências).
- `seeds.txt` — URLs iniciais.
- `pack.mjs` — gera `rastro-dados.zip` com todos os dados e o código.
- `build_site.mjs` — gera o índice leve da página de busca em `docs/indice/`.
- `dados/rastro-NNNN.jsonl` — um registro JSON por linha, arquivos de até 50 MB.
- `rastro-dados.zip` — todos os arquivos compactados.
- `relatorio.json` — estatísticas da coleta.
- `docs/index.html` — página de busca estática publicada no GitHub Pages.

## Resultado da coleta (28/12/2026)

- **50.000 páginas HTML** (status 200) de **147 sites distintos**, em 900 hosts conhecidos.
- **485.485 URLs descobertas** e 57.918 tentativas de busca; 5.497 respostas foram descartadas (robots, erro de rede, tipo não HTML ou status diferente de 200).
- **175,72 MB** de dados JSONL em arquivos de até 50 MB.
- Duração: 28 minutos e 8 segundos (média de 29,6 páginas/s).

| Arquivo | Tamanho | Registros |
|---|---|---|
| `dados/rastro-0001.jsonl` | 52.427.926 bytes | 14.904 |
| `dados/rastro-0002.jsonl` | 52.427.977 bytes | 14.097 |
| `dados/rastro-0003.jsonl` | 52.425.726 bytes | 13.940 |
| `dados/rastro-0004.jsonl` | 26.968.972 bytes | 7.059 |

`rastro-dados.zip` contém todos os arquivos JSONL, `relatorio.json`, `README.md` e o código-fonte.

## Página de busca (GitHub Pages)

A página fica online em: **https://pitocoofc.github.io/rastro-web-index/**

Ela carrega 25 partes JSON com um resumo de cada uma das 50.000 páginas (título, descrição, cabeçalhos, início do texto) e faz a busca no próprio navegador, sem servidor. A busca aceita várias palavras, ignora acentos e maiúsculas, destaca os termos encontrados e ordena por relevância.

```bash
node build_site.mjs   # recria docs/indice/ a partir de dados/*.jsonl
```

O GitHub Pages publica a pasta `docs/` da branch `main`.

## Como rodar

```bash
node crawler.mjs --max=50000 --concurrency=64 --minutes=75
node build_site.mjs
node pack.mjs
```

## Campos de cada registro

| Campo | Descrição |
|---|---|
| `id` | Número sequencial da página capturada |
| `url` | URL solicitada |
| `final_url` | URL final após redirecionamentos |
| `status` | Código HTTP (somente 200 é gravado) |
| `content_type` | Tipo de conteúdo da resposta |
| `lang` | Idioma declarado no HTML |
| `title` | Título da página |
| `description` | Meta descrição |
| `keywords` | Meta palavras-chave |
| `canonical` | URL canônica declarada |
| `headings` | Listas de `h1`, `h2` e `h3` |
| `text` | Texto visível (até 1.200 caracteres) |
| `links` | Até 30 links absolutos encontrados |
| `links_count` | Total de links na página |
| `word_count` | Contagem de palavras do texto visível |
| `depth` | Profundidade a partir das sementes |
| `fetched_at` | Data e hora da coleta (UTC) |
| `elapsed_ms` | Tempo de resposta em milissegundos |
| `size_bytes` | Tamanho do HTML baixado |

## Política de coleta

- User-Agent: `RastroBot/1.0` com link do repositório.
- `robots.txt` é consultado e obedecido, inclusive `Crawl-delay`.
- No máximo 2 conexões simultâneas por site e intervalo mínimo de 350 ms entre requisições ao mesmo site.
- Meta tags `robots` com `nofollow` e cabeçalho `X-Robots-Tag: nofollow` impedem o seguimento de links.
- Somente HTML com status 200 é armazenado; imagens, vídeos, PDFs e outros tipos são ignorados.
