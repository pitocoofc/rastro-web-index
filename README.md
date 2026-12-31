# Rastro Web Index

Crawler de páginas web para motor de busca. Percorre sites a partir de sementes, segue links internos e externos, respeita `robots.txt`, extrai título, descrição, palavras-chave, cabeçalhos, texto, links e metadados, e grava tudo em arquivos JSONL de até 50 MB.

## Dados no Hugging Face

Os arquivos JSONL (`dados/rastro-NNNN.jsonl`) e o índice da página (`indice/`) ficam no dataset público:
**https://huggingface.co/datasets/KELVYN23213213123/rastro-web-index**

O GitHub e o GitHub Pages servem só a página de busca (`docs/index.html`), que carrega o índice do Hugging Face.

## Estrutura

- `crawler.mjs` — crawler (Node.js 18+, sem dependências).
- `seeds.txt` — URLs iniciais (289 linhas, 281 URLs).
- `build_site.mjs` — gera o índice leve da página de busca em `docs/indice/`.
- `enviar-hf.mjs` — envia os JSONL e o índice para o dataset no Hugging Face (retomável; `--loop` acompanha novos arquivos).
- `mover-hd.mjs` — move para o HD externo os JSONL já fechados; roda junto com o crawler.
- `pack.mjs` — gera ZIPs locais com todos os dados e o código (opcional; não vão mais para o GitHub).
- `dados/rastro-NNNN.jsonl` — um registro JSON por linha, arquivos de até 50 MB (não versionados: ficam no HD e no Hugging Face).
- `relatorio.json` — estatísticas das coletas.
- `docs/index.html` — página de busca estática publicada no GitHub Pages.

## Resultado (28/12/2026)

- **130.000 páginas HTML** (status 200) de **189 sites distintos**.
- **441,04 MB** de dados JSONL em 15 arquivos de até 50 MB (52.428.800 bytes).
- **50.000** páginas na coleta inicial (147 sites) + **80.000** páginas na expansão, feita só com os sites que já estavam no índice.
- 130.000 ids únicos (1 a 130.000) e nenhum registro inválido.

| Arquivo | Tamanho | Registros |
|---|---|---|
| `dados/rastro-0001.jsonl` | 52.427.926 bytes | 14.904 |
| `dados/rastro-0002.jsonl` | 52.427.977 bytes | 14.097 |
| `dados/rastro-0003.jsonl` | 52.425.726 bytes | 13.940 |
| `dados/rastro-0004.jsonl` | 26.968.972 bytes | 7.059 |
| `dados/rastro-0005.jsonl` | 3.161.514 bytes | 1.081 |
| `dados/rastro-0006.jsonl` | 796.513 bytes | 250 |
| `dados/rastro-0007.jsonl` | 5.218 bytes | 3 |
| `dados/rastro-0008.jsonl` | 2.510.517 bytes | 791 |
| `dados/rastro-0009.jsonl` | 1.051.520 bytes | 317 |
| `dados/rastro-0010.jsonl` | 52.427.261 bytes | 15.534 |
| `dados/rastro-0011.jsonl` | 52.428.498 bytes | 15.628 |
| `dados/rastro-0012.jsonl` | 52.425.435 bytes | 15.298 |
| `dados/rastro-0013.jsonl` | 52.427.975 bytes | 14.364 |
| `dados/rastro-0014.jsonl` | 52.424.868 bytes | 14.357 |
| `dados/rastro-0015.jsonl` | 8.558.370 bytes | 2.377 |

### Coleta inicial

- 50.000 páginas de 147 sites; 485.485 URLs descobertas e 57.918 tentativas.
- 175,72 MB em JSONL; duração de 28 min 8 s (29,6 páginas/s).

### Expansão (+80.000)

- Feita **antes de qualquer semente nova**: o crawler usou os links guardados nos 50.000 registros atuais como fila inicial, visitando só os hosts já indexados.
- A fila tinha cerca de 95 mil URLs "limpas" (sem páginas especiais, login, busca ou query string). As 80.000 páginas foram atingidas, então **nenhuma semente nova foi adicionada** (`seeds.txt` continua com as mesmas 281 URLs).
- Rodada final: 77.558 páginas em 50 min 52 s (25,4 páginas/s), 115.216 tentativas, 441 MB no total. Rodadas preparatórias gravaram as 2.442 páginas restantes (arquivos 0005 a 0009).
- 42 sites novos apareceram por redirecionamentos e links externos das páginas visitadas.

## Página de busca (GitHub Pages)

A página fica online em: **https://pitocoofc.github.io/rastro-web-index/**

Ela carrega partes JSON com um resumo de cada uma das 130.000 páginas (título, descrição, cabeçalhos, início do texto) e faz a busca no próprio navegador, sem servidor. A busca aceita várias palavras, ignora acentos e maiúsculas, destaca os termos encontrados e ordena por relevância.

```bash
node build_site.mjs --dados-extra=E:/rastro-web-index/dados   # recria docs/indice/ com todos os JSONL
node enviar-hf.mjs --loop --segundos=60                         # envia os arquivos ao Hugging Face
```

O GitHub Pages publica a pasta `docs/` da branch `main`.

## Como rodar

```bash
# coleta nova (apaga dados/ e recomeça do id 1)
node crawler.mjs --max=50000 --concurrency=64 --minutes=75

# expansão: acrescenta dados sem apagar os atuais
node crawler.mjs --append --only-existing --seed-existing-links --max=80000 --concurrency=128 --timeout=10000 --minutes=160 --report=relatorio-faseA.json
node crawler.mjs --append --only-new-hosts --max=50000 --concurrency=64 --minutes=90 --report=relatorio-faseB.json

node build_site.mjs
node pack.mjs
```

Opções de expansão:

- `--append` — mantém os arquivos JSONL existentes e continua os ids.
- `--only-existing` — só visita hosts que já têm páginas no índice.
- `--only-new-hosts` — só visita hosts que ainda não têm páginas no índice.
- `--seed-existing-links` — usa os links dos registros atuais (filtrando páginas especiais, login e query string) como fila inicial.
- `--timeout=10000` — tempo máximo de cada página, em ms.

## Mover dados para o HD

O script `mover-hd.mjs` roda junto com o crawler e envia para o HD externo (`E:/rastro-web-index/dados`) os arquivos `rastro-NNNN.jsonl` já fechados. Ele nunca move o arquivo mais novo de `dados/`, porque o crawler ainda está gravando nele. Copia, confere o hash SHA-256 e só então apaga o original.

```bash
node mover-hd.mjs                                  # destino padrao: E:/rastro-web-index/dados
node mover-hd.mjs --dst=F:/rastro-dados --segundos=15 --estavel=15
node build_site.mjs --dados-extra=E:/rastro-web-index/dados
node pack.mjs --dados-extra=E:/rastro-web-index/dados
```

`build_site.mjs` e `pack.mjs` leem `dados/` e tambem os diretorios de `--dados-extra` (ou da variavel `RASTRO_DADOS_EXTRA`, separados por `;`).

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
- Na expansão, cada site teve no máximo 1.500 tentativas por rodada.
