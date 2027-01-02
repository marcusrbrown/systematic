# Changelog

All notable changes to `@fro.bot/systematic` are listed here, newest first. Entries start with the first release made through the release pull request; earlier releases are on [GitHub Releases](https://github.com/marcusrbrown/systematic/releases).

<!-- release-entries -->

## [3.49.0](https://github.com/marcusrbrown/systematic/compare/v3.48.3...v3.49.0) (2027-01-02)

### Features

* **orchestration:** let the councillor and seats use AFT's read tools and plugin tools granted by name ([#1916](https://github.com/marcusrbrown/systematic/issues/1916)) ([774b4df](https://github.com/marcusrbrown/systematic/commit/774b4df3f3bf2c84d389ca418cab09d6f614028b))

### Bug Fixes

* **orchestration:** refuse the host's own namespaced tools to read-only roles whatever an overlay grants ([#1913](https://github.com/marcusrbrown/systematic/issues/1913)) ([fbc09f3](https://github.com/marcusrbrown/systematic/commit/fbc09f36f8814f7488f028058c442e18d427fae3))

### Documentation

* **harnesses:** list every tool the v2 guard refuses to the no-dispatch roles ([#1919](https://github.com/marcusrbrown/systematic/issues/1919)) ([d9b2076](https://github.com/marcusrbrown/systematic/commit/d9b207618a649f91dcec161abecdcc89c90df98b))

### Tests

* **orchestration:** cover revoking a category grant from the councillor overlay ([#1917](https://github.com/marcusrbrown/systematic/issues/1917)) ([14ef17a](https://github.com/marcusrbrown/systematic/commit/14ef17a87b5eef986d73a17a9acaccb9e117bfe4))

### Performance Improvements

* **ce-connect:** check only what is due on scheduled runs ([#1910](https://github.com/marcusrbrown/systematic/issues/1910)) ([18dcc4a](https://github.com/marcusrbrown/systematic/commit/18dcc4a299246da23a37638d3ba6884f7081220d))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v6 ([#1911](https://github.com/marcusrbrown/systematic/issues/1911)) ([b748c5a](https://github.com/marcusrbrown/systematic/commit/b748c5a869ac30ec6632f05892992a5fb9a7e4e6))
* **deps:** update bfra-me/.github to v6.0.1 ([#1918](https://github.com/marcusrbrown/systematic/issues/1918)) ([4ddb4d7](https://github.com/marcusrbrown/systematic/commit/4ddb4d76a4c8f51cabf172a65308951e3c198146))
* **deps:** update fro-bot/agent to v0.175.0 ([#1914](https://github.com/marcusrbrown/systematic/issues/1914)) ([5d4d4d6](https://github.com/marcusrbrown/systematic/commit/5d4d4d6aee7a8be0be9cfc9976ee6e5a5e5069aa))
* **security:** accept the three other glob 13.0.5 copies for GHSA-3g3m ([#1920](https://github.com/marcusrbrown/systematic/issues/1920)) ([c340340](https://github.com/marcusrbrown/systematic/commit/c34034077b2f8166b839c4933215db6d78c57b12))

## [3.48.3](https://github.com/marcusrbrown/systematic/compare/v3.48.2...v3.48.3) (2027-01-02)

### Bug Fixes

* **orchestration:** say a granted MCP tool must be offered directly in the read-only refusal ([#1908](https://github.com/marcusrbrown/systematic/issues/1908)) ([bcd5e96](https://github.com/marcusrbrown/systematic/commit/bcd5e960bc58f6a5f494d1a0cbd247ba2d6869fc))
* **skills:** say which OpenCode host keeps session MCP tools for the connections researcher ([#1901](https://github.com/marcusrbrown/systematic/issues/1901)) ([f97997e](https://github.com/marcusrbrown/systematic/commit/f97997e867affb98ab44285f4d313471f19340f9))

### Build System

* **dev:** update OpenCode v2 to v2.7.0 ([#1898](https://github.com/marcusrbrown/systematic/issues/1898)) ([2fe2a8c](https://github.com/marcusrbrown/systematic/commit/2fe2a8cf52e805ec35f968fa670de79c6674cc7e))

### Documentation

* **guides:** describe read-only roles under full Code Mode and when an MCP grant works ([#1906](https://github.com/marcusrbrown/systematic/issues/1906)) ([d63b870](https://github.com/marcusrbrown/systematic/commit/d63b87001ca43bf7450a6c8891501252da2c340e))
* **harnesses:** move the CI-observed records to the OpenCode v2 2.7.0 pin ([#1902](https://github.com/marcusrbrown/systematic/issues/1902)) ([61d174a](https://github.com/marcusrbrown/systematic/commit/61d174a4211f35f3d5d71ef68e4e3281fa27a6c9))
* **solutions:** correct three learnings and the guide's MCP limit for OpenCode v2 ([#1900](https://github.com/marcusrbrown/systematic/issues/1900)) ([5e19c60](https://github.com/marcusrbrown/systematic/commit/5e19c606ce49c4747d61062c3963e5256bcf5b54))
* **solutions:** record learnings from the OpenCode 2.7.0, PR skill and Renovate work ([#1899](https://github.com/marcusrbrown/systematic/issues/1899)) ([d18af75](https://github.com/marcusrbrown/systematic/commit/d18af75b8b28c7d1cd6d164234c8ccdf5c934bae))
* **structure:** list the release scripts directory ([#1904](https://github.com/marcusrbrown/systematic/issues/1904)) ([a2b22a0](https://github.com/marcusrbrown/systematic/commit/a2b22a0c98adc07ffb34221d4ab4f510cc54088e))

### Continuous Integration

* **fro-bot:** cancel an outdated review when a new commit arrives ([#1907](https://github.com/marcusrbrown/systematic/issues/1907)) ([3a474ce](https://github.com/marcusrbrown/systematic/commit/3a474ceeb734e313c3e42af4111fed1ddc96293a))

### Miscellaneous Chores

* **dev:** update dependency rimraf to v6.1.7 ([#1896](https://github.com/marcusrbrown/systematic/issues/1896)) ([690a209](https://github.com/marcusrbrown/systematic/commit/690a209daa2be1ccdcb8111515d330ef740f89f4))

## [3.48.2](https://github.com/marcusrbrown/systematic/compare/v3.48.1...v3.48.2) (2027-01-01)

### Bug Fixes

* **connect:** accept a model variant on the parent model ([#1895](https://github.com/marcusrbrown/systematic/issues/1895)) ([9c17bac](https://github.com/marcusrbrown/systematic/commit/9c17bac664b477c408e6aaa409b51ddc8c7e46c6))

### Tests

* **search:** give the live-docs recall test an explicit time limit ([#1891](https://github.com/marcusrbrown/systematic/issues/1891)) ([b6a4554](https://github.com/marcusrbrown/systematic/commit/b6a455426045c2935b04327ce08607a6ecd71043))
* **v2:** stop writing a possible pin version in test comments ([#1892](https://github.com/marcusrbrown/systematic/issues/1892)) ([ac8aef2](https://github.com/marcusrbrown/systematic/commit/ac8aef2af5976218b46c1e4962c6516799e58262))

### Miscellaneous Chores

* **security:** accept the new dev-only tar and glob advisories and drop the resolved ws one ([#1894](https://github.com/marcusrbrown/systematic/issues/1894)) ([6ccbcec](https://github.com/marcusrbrown/systematic/commit/6ccbcecc43b8e4744f01c4dd7851636ea71045f9))

## [3.48.1](https://github.com/marcusrbrown/systematic/compare/v3.48.0...v3.48.1) (2027-01-01)

### Bug Fixes

* **orchestration:** refuse the host API route to non-dispatching agents on OpenCode 2.7.0 ([#1885](https://github.com/marcusrbrown/systematic/issues/1885)) ([4101b2f](https://github.com/marcusrbrown/systematic/commit/4101b2f4d5754c884c6229e3952f047b693c8c83))
* **skills:** stop the PR skill asking about evidence nobody requested ([#1890](https://github.com/marcusrbrown/systematic/issues/1890)) ([8c6f32b](https://github.com/marcusrbrown/systematic/commit/8c6f32bf747ebc7ec787f750ce94eb80612f4171))

### Build System

* **deps:** update Pi to v1.12.0 ([#1872](https://github.com/marcusrbrown/systematic/issues/1872)) ([7fc9c36](https://github.com/marcusrbrown/systematic/commit/7fc9c366eb143cfedaba249036bcb10ae1ca3b7b))
* **dev:** resolve ws under @opencode/simulation to a patched version ([#1886](https://github.com/marcusrbrown/systematic/issues/1886)) ([3639c10](https://github.com/marcusrbrown/systematic/commit/3639c10f19f8a90406cea8a3371def8951f2cc79))

### Documentation

* **orchestration:** record that OpenCode v1 can run a child cancelled before its run starts ([#1883](https://github.com/marcusrbrown/systematic/issues/1883)) ([ca07194](https://github.com/marcusrbrown/systematic/commit/ca07194efdaf4ebe13b85b5ff5060148fb60d783))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.173.0 ([#1864](https://github.com/marcusrbrown/systematic/issues/1864)) ([a72b316](https://github.com/marcusrbrown/systematic/commit/a72b316bb53e91878cccb3a91a64152729bc4ff3))
* **dev:** update dependency typebox to v1.4.13 ([#1884](https://github.com/marcusrbrown/systematic/issues/1884)) ([e4dc5df](https://github.com/marcusrbrown/systematic/commit/e4dc5df59996f555e188691904f8dd5161ff28dd))

## [3.48.0](https://github.com/marcusrbrown/systematic/compare/v3.47.0...v3.48.0) (2026-12-30)

### Features

* **config:** accept [provider/model#variant](https://github.com/provider/model/issues/variant) wherever a model is set ([#1879](https://github.com/marcusrbrown/systematic/issues/1879)) ([7651776](https://github.com/marcusrbrown/systematic/commit/765177651685a9bebc15c9441eec9b3970e4d708))

### Bug Fixes

* **skills:** list pipeline-invocation and validator-template in ce:review's reference files ([#1877](https://github.com/marcusrbrown/systematic/issues/1877)) ([c3124e5](https://github.com/marcusrbrown/systematic/commit/c3124e50330cab4154cbb2522c9a7f935cd778bf))
* **skills:** open a new pull request after creating a branch, not the starting branch's ([#1867](https://github.com/marcusrbrown/systematic/issues/1867)) ([6603229](https://github.com/marcusrbrown/systematic/commit/6603229dc85ed9459c1f774a2e63929d6a78ef9a))

### Documentation

* **harnesses:** move the CI-observed OpenCode v2 rows to 2.6.7 ([#1866](https://github.com/marcusrbrown/systematic/issues/1866)) ([ab818eb](https://github.com/marcusrbrown/systematic/commit/ab818eb49809bb29367ef303a8a27a41ba4a7181))
* **solutions:** correct five learnings and two record lines ([#1876](https://github.com/marcusrbrown/systematic/issues/1876)) ([13310c1](https://github.com/marcusrbrown/systematic/commit/13310c107cb1b5ab4f47c86d678c040cbf5051c6))

### Tests

* give four CPU-bound unit tests an explicit 30 s limit ([#1862](https://github.com/marcusrbrown/systematic/issues/1862)) ([2039e7b](https://github.com/marcusrbrown/systematic/commit/2039e7b82fe0f158ad28238f41bd61021a40cf77))
* handle a null exitCode from Bun.spawnSync ([#1873](https://github.com/marcusrbrown/systematic/issues/1873)) ([0e2b3e0](https://github.com/marcusrbrown/systematic/commit/0e2b3e0df47b6f90466f219d6a20be147f15faa8))

### Continuous Integration

* **release:** start Renovate in fro-bot/agent after a release ([#1881](https://github.com/marcusrbrown/systematic/issues/1881)) ([4f163a2](https://github.com/marcusrbrown/systematic/commit/4f163a2383211a32cafa5d91177e08588c9cae97))

### Miscellaneous Chores

* **deps:** maintain lockfiles ([#1871](https://github.com/marcusrbrown/systematic/issues/1871)) ([b2026fa](https://github.com/marcusrbrown/systematic/commit/b2026fa62b82b0e3fcc8e67d60edac6db17c1173))
* **deps:** update bfra-me/.github to v4.53.0 ([#1863](https://github.com/marcusrbrown/systematic/issues/1863)) ([2a30d17](https://github.com/marcusrbrown/systematic/commit/2a30d17f4b19b5bfc61548d55cfa1c4ffac8e9cd))
* **deps:** update dependency @biomejs/biome to v2.6.12 ([#1855](https://github.com/marcusrbrown/systematic/issues/1855)) ([b1ea7b5](https://github.com/marcusrbrown/systematic/commit/b1ea7b5eda6f556e0191ae4c25674a6942598342))
* **deps:** update fro-bot/agent to v0.172.0 ([#1861](https://github.com/marcusrbrown/systematic/issues/1861)) ([a4b9e05](https://github.com/marcusrbrown/systematic/commit/a4b9e05c13156dffc8ccb380ca11cd084fd557a3))
* **dev:** update dependency typebox to v1.4.12 ([#1853](https://github.com/marcusrbrown/systematic/issues/1853)) ([a8866c6](https://github.com/marcusrbrown/systematic/commit/a8866c629a8f45b90ab757ea72f8d8542dc04516))

## [3.47.0](https://github.com/marcusrbrown/systematic/compare/v3.46.1...v3.47.0) (2026-12-27)

### Features

* **skills:** attach local files to pull requests with gh --attach ([#1850](https://github.com/marcusrbrown/systematic/issues/1850)) ([a85bf12](https://github.com/marcusrbrown/systematic/commit/a85bf1205d677c75bf319fcd78fe5f133a9ef225))

### Build System

* **dev:** update OpenCode v2 to v2.6.7 ([#1852](https://github.com/marcusrbrown/systematic/issues/1852)) ([eb0f707](https://github.com/marcusrbrown/systematic/commit/eb0f707dc7c00b81133e02c68ee7ee805e7902a9))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.171.0 ([#1854](https://github.com/marcusrbrown/systematic/issues/1854)) ([cf670a1](https://github.com/marcusrbrown/systematic/commit/cf670a1ae7dd81b6f4e2b38074b932bb24473d43))

## [3.46.1](https://github.com/marcusrbrown/systematic/compare/v3.46.0...v3.46.1) (2026-12-25)

### Bug Fixes

* **skills:** name Pi 1.11.0 in the Pi profile and refresh the pin records ([#1845](https://github.com/marcusrbrown/systematic/issues/1845)) ([fb69c4d](https://github.com/marcusrbrown/systematic/commit/fb69c4d205baf1437913c384dce1035ee184e086))
* **skills:** split ce:plan into an entry file and references so it loads whole ([#1841](https://github.com/marcusrbrown/systematic/issues/1841)) ([c4cdeaf](https://github.com/marcusrbrown/systematic/commit/c4cdeafbd25ea5061fbd5e3999f9667cc31f63e3))
* **v2:** refuse automation.update to the no-dispatch roles ([#1847](https://github.com/marcusrbrown/systematic/issues/1847)) ([f83cfb5](https://github.com/marcusrbrown/systematic/commit/f83cfb5d4755895cf7fb831889c16bc1567b7db5))
* **v2:** refuse session create, prompt and interrupt to the no-dispatch roles ([#1836](https://github.com/marcusrbrown/systematic/issues/1836)) ([4b97cfc](https://github.com/marcusrbrown/systematic/commit/4b97cfc80d61d7319b7231feb77e27e86fced408))

### Build System

* **deps:** update Pi to v1.11.0 ([#1843](https://github.com/marcusrbrown/systematic/issues/1843)) ([56db7c3](https://github.com/marcusrbrown/systematic/commit/56db7c328dccbb9ea0f52154078a10f868de9bc0))
* **dev:** update dependency conventional-changelog-conventionalcommits to v10.4.3 ([#1831](https://github.com/marcusrbrown/systematic/issues/1831)) ([6989254](https://github.com/marcusrbrown/systematic/commit/6989254012026a8b4341e79d2e6578dbcb97541d))
* **dev:** update OpenCode v2 to v2.6.5 ([#1821](https://github.com/marcusrbrown/systematic/issues/1821)) ([7aca956](https://github.com/marcusrbrown/systematic/commit/7aca956b0668372cf49e534fa02d81de8c606caa))

### Documentation

* **solutions:** refresh two learnings and record that a presence gate does not limit a living doc's size ([#1846](https://github.com/marcusrbrown/systematic/issues/1846)) ([1f5b769](https://github.com/marcusrbrown/systematic/commit/1f5b76901827b48ac490c6e3a26c8c05f526a38c))

### Continuous Integration

* **fro-bot:** let a brokered push change HARNESSES.md and ATTRIBUTIONS.md ([#1839](https://github.com/marcusrbrown/systematic/issues/1839)) ([117f0c9](https://github.com/marcusrbrown/systematic/commit/117f0c99a0690a98b87ed4df6524438b7c1e23a8))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.52.0 ([#1834](https://github.com/marcusrbrown/systematic/issues/1834)) ([a1a5da3](https://github.com/marcusrbrown/systematic/commit/a1a5da38e80a00fecc7bc63c4470dbc71bba7e83))
* **deps:** update fro-bot/agent to v0.170.0 ([#1835](https://github.com/marcusrbrown/systematic/issues/1835)) ([5fce9a9](https://github.com/marcusrbrown/systematic/commit/5fce9a9836f8599753f5bb377dcabe766b815924))
* **dev:** update dependency typebox to v1.4.11 ([#1842](https://github.com/marcusrbrown/systematic/issues/1842)) ([5f9308b](https://github.com/marcusrbrown/systematic/commit/5f9308ba466179b25936c23d7bf153ae9ad9c9a8))
* **security:** correct the tar and glob facts in the accepted-risk list ([#1833](https://github.com/marcusrbrown/systematic/issues/1833)) ([be78f0f](https://github.com/marcusrbrown/systematic/commit/be78f0f3f181ba93743f40f6376b2fbea55054a9))

## [3.46.0](https://github.com/marcusrbrown/systematic/compare/v3.45.0...v3.46.0) (2026-12-23)

### Features

* **diagnostics:** show Systematic's diagnostics as toasts on OpenCode v1 and keep them off the screen ([#1817](https://github.com/marcusrbrown/systematic/issues/1817)) ([f2210be](https://github.com/marcusrbrown/systematic/commit/f2210beababdaeec3838d48aef4bd330f503fc4d))
* **diagnostics:** show Systematic's diagnostics as toasts on OpenCode v2 and add /systematic-diagnostics ([#1824](https://github.com/marcusrbrown/systematic/issues/1824)) ([8169e64](https://github.com/marcusrbrown/systematic/commit/8169e64ba4b69262b70c93f16a29be4487ab2a07))

### Bug Fixes

* **bootstrap:** leave the bootstrap out of OpenCode v1 compaction requests ([#1820](https://github.com/marcusrbrown/systematic/issues/1820)) ([a663d14](https://github.com/marcusrbrown/systematic/commit/a663d144ed8501635e9bf751c6a10421dda23c06))
* **diagnostics:** shorten a path in a toast only where it starts, and skip unused bootstrap files ([#1818](https://github.com/marcusrbrown/systematic/issues/1818)) ([9244969](https://github.com/marcusrbrown/systematic/commit/9244969c025b38834f50b245c0c668381f9feb3a))
* **sketcher:** apply Sketcher's limits when another plugin adds text around its prompt ([#1825](https://github.com/marcusrbrown/systematic/issues/1825)) ([2d45687](https://github.com/marcusrbrown/systematic/commit/2d45687145d2f9d8043ae957fd4aaf74375d9e98))
* **sketcher:** report when another plugin stops Sketcher's limits from applying ([#1832](https://github.com/marcusrbrown/systematic/issues/1832)) ([bda3a87](https://github.com/marcusrbrown/systematic/commit/bda3a8742a1d62641830eed00635380c23209b0a))
* **skills:** split ce:compound-refresh into an entry file and references so it loads whole ([#1814](https://github.com/marcusrbrown/systematic/issues/1814)) ([39f75be](https://github.com/marcusrbrown/systematic/commit/39f75be4384a4485d66acfd767bc72f5bf95169c))
* **skills:** state ce:compound-refresh's write, stop, ask and commit rules once ([#1829](https://github.com/marcusrbrown/systematic/issues/1829)) ([3f39a13](https://github.com/marcusrbrown/systematic/commit/3f39a13877f8792fdeca708a828e19ac8876f4c0))

### Build System

* **dev:** update dependency conventional-changelog-conventionalcommits to v10.4.2 ([#1822](https://github.com/marcusrbrown/systematic/issues/1822)) ([2016844](https://github.com/marcusrbrown/systematic/commit/20168447a19a4f38f314c12628e21c5e61f1b861))

### Documentation

* drop the unused remark-gfm plugin, move rehype-mermaid to the processor and correct two learnings ([#1823](https://github.com/marcusrbrown/systematic/issues/1823)) ([c2dd7cf](https://github.com/marcusrbrown/systematic/commit/c2dd7cf925c04849a46169dc1f5d305d70d781c6))

### Tests

* **sketcher:** match the reworded Code Mode agents guide from OpenCode 2.6.5 ([#1827](https://github.com/marcusrbrown/systematic/issues/1827)) ([da31e5b](https://github.com/marcusrbrown/systematic/commit/da31e5bd50cd9fd965ed8ed478775021a771acab)), references [#1821](https://github.com/marcusrbrown/systematic/issues/1821)

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.168.0 ([#1816](https://github.com/marcusrbrown/systematic/issues/1816)) ([8acc850](https://github.com/marcusrbrown/systematic/commit/8acc850a134b0d18fbb17ae024af1a5d86ac47e2))
* **deps:** update fro-bot/agent to v0.169.0 ([#1826](https://github.com/marcusrbrown/systematic/issues/1826)) ([94eaa2f](https://github.com/marcusrbrown/systematic/commit/94eaa2f2096332803ba28d8137030b98b2b8b04c))
* **security:** accept the promzard and domutils advisories behind the Scorecard alert ([#1819](https://github.com/marcusrbrown/systematic/issues/1819)) ([a9ebef8](https://github.com/marcusrbrown/systematic/commit/a9ebef81929f06627361d985de5a14286657fd2b))

## [3.45.0](https://github.com/marcusrbrown/systematic/compare/v3.44.2...v3.45.0) (2026-12-22)

### Features

* **sketcher:** keep named extra tools and report unreachable MCP servers ([#1813](https://github.com/marcusrbrown/systematic/issues/1813)) ([1044056](https://github.com/marcusrbrown/systematic/commit/1044056c842d7a4f9f5f84ed92b36ce70136b844))

### Bug Fixes

* **skills:** let a plan exempt from the prior-art survey start in ce:work ([#1810](https://github.com/marcusrbrown/systematic/issues/1810)) ([4e206af](https://github.com/marcusrbrown/systematic/commit/4e206af7cebd4f5c5dd18bf660c766d72bd5d7b1))

### Build System

* **dev:** update OpenCode v2 to v2.6.2 ([#1792](https://github.com/marcusrbrown/systematic/issues/1792)) ([c25dda2](https://github.com/marcusrbrown/systematic/commit/c25dda2508791e724596f36cf17144413280b368))

### Documentation

* **harnesses:** record the OpenCode 2.6.4 pin in the evidence rows ([#1811](https://github.com/marcusrbrown/systematic/issues/1811)) ([9dc2499](https://github.com/marcusrbrown/systematic/commit/9dc2499a92404c0e35d8b0c40bbeea933a0492e8))

### Tests

* **sketcher:** make the held-event check in S17 deterministic ([#1806](https://github.com/marcusrbrown/systematic/issues/1806)) ([7747487](https://github.com/marcusrbrown/systematic/commit/77474874a4adc44aaa311701ed7d3c487e161bfb))

### Code Refactoring

* **skills:** move ce:review's branch-only text into reference files ([#1809](https://github.com/marcusrbrown/systematic/issues/1809)) ([60a2ca8](https://github.com/marcusrbrown/systematic/commit/60a2ca82c7cefdce57748758b13f0d57729593fb))

### Miscellaneous Chores

* **dev:** update dependency playwright to v1.66.1 ([#1793](https://github.com/marcusrbrown/systematic/issues/1793)) ([e4f5739](https://github.com/marcusrbrown/systematic/commit/e4f57394dceb12400a802ccbef60b1224bc5ae36))

## [3.44.2](https://github.com/marcusrbrown/systematic/compare/v3.44.1...v3.44.2) (2026-12-22)

### Bug Fixes

* **v2:** restore long skills after a restart on OpenCode 2.6.4 and later ([#1803](https://github.com/marcusrbrown/systematic/issues/1803)) ([c553aaf](https://github.com/marcusrbrown/systematic/commit/c553aaf60c4c04840e7a6d63bca2502516441dae))

### Build System

* **dev:** bump @tintinweb/pi-subagents to 0.27.0 ([#1788](https://github.com/marcusrbrown/systematic/issues/1788)) ([8e43fab](https://github.com/marcusrbrown/systematic/commit/8e43fab424f61b00537514a5bfe96b9d40c27df8))
* **dev:** refresh glob copies to 13.0.7 ([#1782](https://github.com/marcusrbrown/systematic/issues/1782)) ([1224028](https://github.com/marcusrbrown/systematic/commit/1224028738b88f7f0b2cdbfda60accf73c488351))
* **dev:** update dependency @semantic-release/exec to v8.0.1 ([#1800](https://github.com/marcusrbrown/systematic/issues/1800)) ([a406278](https://github.com/marcusrbrown/systematic/commit/a406278be50c40095c5e3e755e51887e48cc53ae))
* **dev:** update dependency semantic-release to v26.0.3 ([#1801](https://github.com/marcusrbrown/systematic/issues/1801)) ([d29ef2b](https://github.com/marcusrbrown/systematic/commit/d29ef2b431c697794b1a45e190cb1d4edcc98cca))
* **dev:** update Starlight to 0.43 and satteri to 0.11 ([#1789](https://github.com/marcusrbrown/systematic/issues/1789)) ([d829b45](https://github.com/marcusrbrown/systematic/commit/d829b451ce7479998317ffb98b3497f375d6ef84))

### Documentation

* **solutions:** record five learnings and correct the docs they make stale ([#1785](https://github.com/marcusrbrown/systematic/issues/1785)) ([3eecf94](https://github.com/marcusrbrown/systematic/commit/3eecf9426d8bbcffe728b266bcfbe3a443323f08))
* **solutions:** record the bare-opencode and process.emit guards in the real-host CI learning ([#1783](https://github.com/marcusrbrown/systematic/issues/1783)) ([63bc7d3](https://github.com/marcusrbrown/systematic/commit/63bc7d340beb1c195ad1731922b74a96781f303c))
* **solutions:** refresh eight learnings that cite moved code ([#1805](https://github.com/marcusrbrown/systematic/issues/1805)) ([ff36afb](https://github.com/marcusrbrown/systematic/commit/ff36afbddf49535021e21baa4ea7693c28e90d89))

### Continuous Integration

* **fro-bot:** drop the resolved js-yaml accepted risk ([#1802](https://github.com/marcusrbrown/systematic/issues/1802)) ([4fca315](https://github.com/marcusrbrown/systematic/commit/4fca315bc611ce47c0d908061a8dd4e677464ccd))

### Miscellaneous Chores

* **deps:** update actions/create-github-app-token action to v3.5.0 ([#1784](https://github.com/marcusrbrown/systematic/issues/1784)) ([57c7858](https://github.com/marcusrbrown/systematic/commit/57c78584672497f77708acd83bfc313c49f2aacc))
* **dev:** update dependency agent-browser to v0.45.1 ([#1798](https://github.com/marcusrbrown/systematic/issues/1798)) ([19e27b4](https://github.com/marcusrbrown/systematic/commit/19e27b49d40cb2057034f378394ca1929e3c1525))
* **dev:** update dependency markdownlint-cli to v0.50.1 ([#1799](https://github.com/marcusrbrown/systematic/issues/1799)) ([24192d7](https://github.com/marcusrbrown/systematic/commit/24192d7c2cf417afbc1d6cf04d98958046064bde))

## [3.44.1](https://github.com/marcusrbrown/systematic/compare/v3.44.0...v3.44.1) (2026-12-17)

### Bug Fixes

* **skills:** name agents by bare stem in bundled text ([#1778](https://github.com/marcusrbrown/systematic/issues/1778)) ([861d449](https://github.com/marcusrbrown/systematic/commit/861d449cd4c7d3a497d683c0cd9b024af62fcfa7))

### Build System

* **dev:** bump semantic-release to 26.0.2 and @semantic-release/exec to 8.0.0 ([#1769](https://github.com/marcusrbrown/systematic/issues/1769)) ([78a0574](https://github.com/marcusrbrown/systematic/commit/78a057406570a4b380e7b92ca73315573823e6d8))
* **dev:** pin OpenCode v2 to 2.6.1 ([#1776](https://github.com/marcusrbrown/systematic/issues/1776)) ([168e657](https://github.com/marcusrbrown/systematic/commit/168e657364733c8df8ec7e788cedadff80be7b1f))
* **dev:** resolve semver to a patched version ([#1764](https://github.com/marcusrbrown/systematic/issues/1764)) ([933b57f](https://github.com/marcusrbrown/systematic/commit/933b57f69e383e951d5a1756354a86ad28e2f208))

### Documentation

* **guides:** describe OpenCode's own subagents beside the bundled ones ([#1775](https://github.com/marcusrbrown/systematic/issues/1775)) ([4ce9a44](https://github.com/marcusrbrown/systematic/commit/4ce9a44f8ff03ab9fcc600db8076b1037a315b67))
* **sketcher:** say how a script starts subagents and what the usage line counts ([#1770](https://github.com/marcusrbrown/systematic/issues/1770)) ([4214541](https://github.com/marcusrbrown/systematic/commit/4214541fbfb5ed57e6222d24b02b24f14fd3bc8a))
* **solutions:** cite tests by name and mark cites to removed tests ([#1767](https://github.com/marcusrbrown/systematic/issues/1767)) ([c44f825](https://github.com/marcusrbrown/systematic/commit/c44f8258d16196ae0b5cad81bd4fdf4e94cda78d))
* **solutions:** correct cites to moved tests and the isolate-agent default ([#1765](https://github.com/marcusrbrown/systematic/issues/1765)) ([2becb6e](https://github.com/marcusrbrown/systematic/commit/2becb6e0f48a19bd014cb79836a8b87d19a2ee3f))

### Continuous Integration

* run CI and the release job on Node 26 ([#1766](https://github.com/marcusrbrown/systematic/issues/1766)) ([413ded9](https://github.com/marcusrbrown/systematic/commit/413ded957b71fa5f6162ef6971a266d85b543da6))

### Miscellaneous Chores

* **connect:** remove the one-time stamp-revisions operation ([#1753](https://github.com/marcusrbrown/systematic/issues/1753)) ([c26fb1c](https://github.com/marcusrbrown/systematic/commit/c26fb1c6287f3ead271e29e8a82d3e12bb0c4b52))
* **deps:** update bfra-me/.github to v4.50.0 ([#1773](https://github.com/marcusrbrown/systematic/issues/1773)) ([6d3132a](https://github.com/marcusrbrown/systematic/commit/6d3132a624b98a9330aee49b60b00e61c27499e1))
* **deps:** update dependency @biomejs/biome to v2.6.11 ([#1750](https://github.com/marcusrbrown/systematic/issues/1750)) ([e61e2e8](https://github.com/marcusrbrown/systematic/commit/e61e2e87b3c721b65889f192de40604790b8ef78))
* **deps:** update fro-bot/agent to v0.167.0 ([#1768](https://github.com/marcusrbrown/systematic/issues/1768)) ([b05371d](https://github.com/marcusrbrown/systematic/commit/b05371d22303accf643ff319fde2d15a144fbecb))
* **deps:** update fro-bot/agent to v0.167.1 ([#1772](https://github.com/marcusrbrown/systematic/issues/1772)) ([3cc3113](https://github.com/marcusrbrown/systematic/commit/3cc3113e552b611fb32e0cff75d8b3bb3cb9bd8a))
* **dev:** update dependency rimraf to v6.1.5 ([#1758](https://github.com/marcusrbrown/systematic/issues/1758)) ([624b45f](https://github.com/marcusrbrown/systematic/commit/624b45f533d90c47ad3a1fa6bf7aef7679b23bd0))

## [3.44.0](https://github.com/marcusrbrown/systematic/compare/v3.43.3...v3.44.0) (2026-12-16)

### Features

* **opencode:** read packaged skill files without a permission ask on OpenCode v2 ([#1755](https://github.com/marcusrbrown/systematic/issues/1755)) ([5172278](https://github.com/marcusrbrown/systematic/commit/517227830721b7c4b2d87242ee4028d6418efb89))
* **search:** offer durable-output search to Code Mode on OpenCode v2 ([#1749](https://github.com/marcusrbrown/systematic/issues/1749)) ([cf7ec56](https://github.com/marcusrbrown/systematic/commit/cf7ec56aa251d8ccd9512d5ca5354a1d63babba4))

### Build System

* **dev:** resolve minimatch 11 to a patched version ([#1760](https://github.com/marcusrbrown/systematic/issues/1760)) ([35a2555](https://github.com/marcusrbrown/systematic/commit/35a25558401fdfaddfcf651529199f595102b61c))

### Documentation

* **solutions:** correct cites to code that moved in four learnings ([#1756](https://github.com/marcusrbrown/systematic/issues/1756)) ([59daa90](https://github.com/marcusrbrown/systematic/commit/59daa905bddbf3ede8f4bc190080668de0acad65))

### Continuous Integration

* **renovate:** cap cross-spawn below 8 ([#1761](https://github.com/marcusrbrown/systematic/issues/1761)) ([996609b](https://github.com/marcusrbrown/systematic/commit/996609b80e2bce98aad11c753d8e16ebc05ef3d5))

### Miscellaneous Chores

* **deps:** drop redundant fast-uri and markdown-it overrides ([#1762](https://github.com/marcusrbrown/systematic/issues/1762)) ([d855036](https://github.com/marcusrbrown/systematic/commit/d8550365529873bd4052edd970c36fdab5fa073f))

## [3.43.3](https://github.com/marcusrbrown/systematic/compare/v3.43.2...v3.43.3) (2026-12-15)

### Bug Fixes

* **connect:** look the saved ledger cache up again before reporting a failed save ([#1752](https://github.com/marcusrbrown/systematic/issues/1752)) ([15dd0ca](https://github.com/marcusrbrown/systematic/commit/15dd0caa2889793df1210484699ccd340659b517))
* **skills:** stop a review when the skill cannot read its own reference files ([#1751](https://github.com/marcusrbrown/systematic/issues/1751)) ([a274bd7](https://github.com/marcusrbrown/systematic/commit/a274bd73a2ce7bd25dbff16b5972a436dd3b9557))

## [3.43.2](https://github.com/marcusrbrown/systematic/compare/v3.43.1...v3.43.2) (2026-12-15)

### Bug Fixes

* **connect:** restore revision stamps on report rows stored before revisions ([#1745](https://github.com/marcusrbrown/systematic/issues/1745)) ([526f3e2](https://github.com/marcusrbrown/systematic/commit/526f3e2e79ed6d50556b493356ba462ff8e96586))
* **skills:** remove pointers to reference files that do not exist, and check for them ([#1742](https://github.com/marcusrbrown/systematic/issues/1742)) ([452c533](https://github.com/marcusrbrown/systematic/commit/452c533a5c5b6dce8a499b85c4818e890531ee84))

### Build System

* **deps:** update Pi to v1.9.1 ([#1729](https://github.com/marcusrbrown/systematic/issues/1729)) ([8fcaf62](https://github.com/marcusrbrown/systematic/commit/8fcaf621fb5b32456c1ab9c000a6e52da981182c))

### Documentation

* **scripts:** say the resource path rule checks fenced lines ([#1748](https://github.com/marcusrbrown/systematic/issues/1748)) ([513ad83](https://github.com/marcusrbrown/systematic/commit/513ad83c6bcd00a39a725cc4229bb044e15734b4))

### Tests

* **sketcher:** assert the Code Mode agents guide only where the host has it ([#1747](https://github.com/marcusrbrown/systematic/issues/1747)) ([67ec3d4](https://github.com/marcusrbrown/systematic/commit/67ec3d470a99465aedfd8b28f53797a6c4d3a914))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.49.0 ([#1741](https://github.com/marcusrbrown/systematic/issues/1741)) ([1a445a2](https://github.com/marcusrbrown/systematic/commit/1a445a266586737fdce3d301058392f48b9893b3))
* **deps:** update fro-bot/agent to v0.166.0 ([#1738](https://github.com/marcusrbrown/systematic/issues/1738)) ([f9e8cee](https://github.com/marcusrbrown/systematic/commit/f9e8ceeec2fd3416ed685b6fe763f9f87cadbe3f))

## [3.43.1](https://github.com/marcusrbrown/systematic/compare/v3.43.0...v3.43.1) (2026-12-15)

### Bug Fixes

* require OpenCode v2 2.4.2 ([#1736](https://github.com/marcusrbrown/systematic/issues/1736)) ([4b447e5](https://github.com/marcusrbrown/systematic/commit/4b447e54c7c9ed400a4655430cb9df09b0b3313d))
* **sketcher:** free the seat name when sketcher is off, and bound the usage lookups ([#1724](https://github.com/marcusrbrown/systematic/issues/1724)) ([328a4f5](https://github.com/marcusrbrown/systematic/commit/328a4f59f54067f95dac3acc36dad5007628292d))
* **sketcher:** leave MCP and Code Mode agent instructions out of a shell-only request ([#1734](https://github.com/marcusrbrown/systematic/issues/1734)) ([49941c2](https://github.com/marcusrbrown/systematic/commit/49941c27195c60ea17e5f37f49dc1b0cc1c8cfc8))
* **sketcher:** leave skills that need subagents out of the skills list ([#1725](https://github.com/marcusrbrown/systematic/issues/1725)) ([4e443e5](https://github.com/marcusrbrown/systematic/commit/4e443e59028fe52a353110cde78c8dbefb96a3f0))
* **sketcher:** limit the compaction summary request like any other sketcher request ([#1721](https://github.com/marcusrbrown/systematic/issues/1721)) ([2143b3c](https://github.com/marcusrbrown/systematic/commit/2143b3c95c05a6bfdaa2214ed1dde5ab9fa6aacc))
* **skills:** state the document-review routing step in the skill ([#1730](https://github.com/marcusrbrown/systematic/issues/1730)) ([9054130](https://github.com/marcusrbrown/systematic/commit/905413005066c7e4f5c361a47fa3c95235f64638))

### Build System

* **deps:** update Pi to v1.9.0 ([#1709](https://github.com/marcusrbrown/systematic/issues/1709)) ([def671c](https://github.com/marcusrbrown/systematic/commit/def671c58f5ce79c455586ca73c0e3b3b2c04622))

### Documentation

* **solutions:** refresh four learnings that no longer matched the code ([#1728](https://github.com/marcusrbrown/systematic/issues/1728)) ([ad49768](https://github.com/marcusrbrown/systematic/commit/ad49768257d720066a621ca60e55c2d1e7384f8d))
* **solutions:** stop citing tests that no longer exist ([#1731](https://github.com/marcusrbrown/systematic/issues/1731)) ([6328e65](https://github.com/marcusrbrown/systematic/commit/6328e65c461ca2abca84573448056f2b388bb8a9))

### Tests

* drive the v1 bootstrap skip check through the real hook ([#1720](https://github.com/marcusrbrown/systematic/issues/1720)) ([50ba155](https://github.com/marcusrbrown/systematic/commit/50ba155080ec37549132c1bb5e8210d3a368e15c))
* remove tests that pin prose ([#1718](https://github.com/marcusrbrown/systematic/issues/1718)) ([73844c7](https://github.com/marcusrbrown/systematic/commit/73844c7903e93103b2cecf1b2c13478f8e540824))

### Continuous Integration

* **fro-bot:** accept the two glob advisories that need glob 14 ([#1733](https://github.com/marcusrbrown/systematic/issues/1733)) ([e7931ad](https://github.com/marcusrbrown/systematic/commit/e7931adb5f99e003e64eb92a34a18c39b937879c))
* **fro-bot:** correct the accepted-risk reason for the glob advisory ([#1732](https://github.com/marcusrbrown/systematic/issues/1732)) ([75ff3c4](https://github.com/marcusrbrown/systematic/commit/75ff3c4a6d49110c35d3b1a5383b43bd4b1ea9ff))

### Miscellaneous Chores

* **deps:** maintain lockfiles ([#1740](https://github.com/marcusrbrown/systematic/issues/1740)) ([da8f512](https://github.com/marcusrbrown/systematic/commit/da8f5125897e083d52eadedad46bc72ec1b13f39))
* **dev:** update dependency @types/node to v24.19.5 ([#1719](https://github.com/marcusrbrown/systematic/issues/1719)) ([f40b19b](https://github.com/marcusrbrown/systematic/commit/f40b19b1b2d95df2c873f580c8b230af58737648))
* **dev:** update dependency playwright to v1.66.0 ([#1722](https://github.com/marcusrbrown/systematic/issues/1722)) ([fb2c01f](https://github.com/marcusrbrown/systematic/commit/fb2c01f26a39c1f47c9e4b1de0dbae28b81e6afa))
* **security:** record the accepted dev-only advisories for the Scorecard vulnerability check ([#1727](https://github.com/marcusrbrown/systematic/issues/1727)) ([faf4233](https://github.com/marcusrbrown/systematic/commit/faf4233ab046068060eaa0cb288aa9256778d445))

## [3.43.0](https://github.com/marcusrbrown/systematic/compare/v3.42.0...v3.43.0) (2026-12-13)

### Features

* **agents:** add sketcher, an opt-in minimal primary agent for OpenCode v2 ([#1707](https://github.com/marcusrbrown/systematic/issues/1707)) ([15efefe](https://github.com/marcusrbrown/systematic/commit/15efefed2ad030648768b9a5a28aa95cafb1fb30))

### Bug Fixes

* **skills:** tell agents to run the test files they touched, not the whole suite ([#1716](https://github.com/marcusrbrown/systematic/issues/1716)) ([be2eb41](https://github.com/marcusrbrown/systematic/commit/be2eb41e88711a055cf2ffaaa2a95dceb89c1f40))

### Build System

* **dev:** update OpenCode v2 to v2.5.0 ([#1704](https://github.com/marcusrbrown/systematic/issues/1704)) ([884d4c6](https://github.com/marcusrbrown/systematic/commit/884d4c68d8b89ce53253724d44dbd2a81dfa7560))

### Tests

* move tests that start processes out of the unit tier ([#1711](https://github.com/marcusrbrown/systematic/issues/1711)) ([09f9327](https://github.com/marcusrbrown/systematic/commit/09f9327295c364216178655a8f19e30ea2c85a7a))
* move the remaining process tests out of the unit tier ([#1714](https://github.com/marcusrbrown/systematic/issues/1714)) ([53d664d](https://github.com/marcusrbrown/systematic/commit/53d664dae56fc1a0d7e71e21b359fe2b3fc5f61c))

### Continuous Integration

* **fro-bot:** name the test tiers in the agent prompts ([#1715](https://github.com/marcusrbrown/systematic/issues/1715)) ([2fa10d0](https://github.com/marcusrbrown/systematic/commit/2fa10d023c9a40ad4eb4300167aef5335b60bee5))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.165.1 ([#1713](https://github.com/marcusrbrown/systematic/issues/1713)) ([e0286d0](https://github.com/marcusrbrown/systematic/commit/e0286d017c8381eb20046962892af523731bd816))

## [3.42.0](https://github.com/marcusrbrown/systematic/compare/v3.41.3...v3.42.0) (2026-12-12)

### Features

* **pi:** curate learnings-researcher for pi-subagents ([#1697](https://github.com/marcusrbrown/systematic/issues/1697)) ([5bcb909](https://github.com/marcusrbrown/systematic/commit/5bcb909ee99dbf09327b3b27ae2937835755b913))
* **pi:** curate the review personas that ce:review dispatches ([#1693](https://github.com/marcusrbrown/systematic/issues/1693)) ([36ebd82](https://github.com/marcusrbrown/systematic/commit/36ebd82ef389e8e167dcffd4ceb37a694fce6e0a))

### Bug Fixes

* **pi:** keep the routing notice out of the delegated answer ([#1695](https://github.com/marcusrbrown/systematic/issues/1695)) ([c2ff8db](https://github.com/marcusrbrown/systematic/commit/c2ff8db8cc0127a6d8c80577f5137811cd6c0e5d))
* **skills:** say packaged Pi personas do not carry the tool allowlist ([#1699](https://github.com/marcusrbrown/systematic/issues/1699)) ([86a2f89](https://github.com/marcusrbrown/systematic/commit/86a2f89cc08e1a952edd142cb7839214f77b8e69))
* **skills:** tell Pi sessions which delegation path fits a workflow ([#1696](https://github.com/marcusrbrown/systematic/issues/1696)) ([01a1d9b](https://github.com/marcusrbrown/systematic/commit/01a1d9b56873cf73534ae54a1adde967230b8af5))

### Build System

* **dev:** update OpenCode v2 to v2.4.5 ([#1667](https://github.com/marcusrbrown/systematic/issues/1667)) ([b4c40e7](https://github.com/marcusrbrown/systematic/commit/b4c40e7a7c1e7afd904ee6d042121340cc4991ff))

### Documentation

* **plans:** plan sketcher, a minimal primary agent for OpenCode v2 ([#1703](https://github.com/marcusrbrown/systematic/issues/1703)) ([792df73](https://github.com/marcusrbrown/systematic/commit/792df73441940b2d1a08bcb2bf3de68f2dd736ff))
* **solutions:** correct the last references to the removed registry ([#1698](https://github.com/marcusrbrown/systematic/issues/1698)) ([32678e1](https://github.com/marcusrbrown/systematic/commit/32678e1a920bc9356df03a6a891e24c003418f5e))
* **solutions:** mark the OCX registry learnings as history ([#1692](https://github.com/marcusrbrown/systematic/issues/1692)) ([e23c5e8](https://github.com/marcusrbrown/systematic/commit/e23c5e84ee65cdaa30ca49beaf7b89cc13784a8d))

### Continuous Integration

* **fro-bot:** keep agent sessions in S3 ([#1702](https://github.com/marcusrbrown/systematic/issues/1702)) ([18c6053](https://github.com/marcusrbrown/systematic/commit/18c60534783822dc52a5e9ee4875a8a34ee8e580))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.164.1 ([#1675](https://github.com/marcusrbrown/systematic/issues/1675)) ([f9e7d11](https://github.com/marcusrbrown/systematic/commit/f9e7d1194d7a355b9a034e49054f9d1b69e730ea))

## [3.41.3](https://github.com/marcusrbrown/systematic/compare/v3.41.2...v3.41.3) (2026-12-11)

### Bug Fixes

* **skills:** stop pasting the persona into prompts for bundled reviewers ([#1690](https://github.com/marcusrbrown/systematic/issues/1690)) ([3c02b56](https://github.com/marcusrbrown/systematic/commit/3c02b566ec11529968537a626686f4973ebece25))
* **skills:** tell review subagents not to fetch guessed URLs ([#1679](https://github.com/marcusrbrown/systematic/issues/1679)) ([774d86f](https://github.com/marcusrbrown/systematic/commit/774d86fa40c13738798f4de02fa70b0b118ac603))

### Documentation

* **solutions:** refresh five learnings that no longer matched the code ([#1684](https://github.com/marcusrbrown/systematic/issues/1684)) ([078590e](https://github.com/marcusrbrown/systematic/commit/078590e73786ab30ee55080c29bf710b18246a5b))
* **solutions:** refresh ten more learnings that no longer matched the code ([#1687](https://github.com/marcusrbrown/systematic/issues/1687)) ([c057e63](https://github.com/marcusrbrown/systematic/commit/c057e63ee81be80c13b19f6bc74c2666ec2b46d7))

### Continuous Integration

* **fro-bot:** accept the tar and ws advisories and run the daily unit tests from /var/tmp ([#1683](https://github.com/marcusrbrown/systematic/issues/1683)) ([4e5279b](https://github.com/marcusrbrown/systematic/commit/4e5279bbdeeb08dcbb802dddc1bb697e4b99b6f0))
* **fro-bot:** keep ce:review's Coverage section in the posted review ([#1681](https://github.com/marcusrbrown/systematic/issues/1681)) ([21c8a40](https://github.com/marcusrbrown/systematic/commit/21c8a40941c7fcd947e13ab893a0cc9a5e0438fd))
* **renovate:** let Renovate update bun.lock itself ([#1686](https://github.com/marcusrbrown/systematic/issues/1686)) ([132a4ae](https://github.com/marcusrbrown/systematic/commit/132a4aea1a4c72904bcf0115656dd083d2d78a6a))
* stop requiring the Registry check ([#1685](https://github.com/marcusrbrown/systematic/issues/1685)) ([106203b](https://github.com/marcusrbrown/systematic/commit/106203b10015fd17758640ca167ed29f19597511))

### Code Refactoring

* **scripts:** drop the unused repo parameter from checkContent ([#1682](https://github.com/marcusrbrown/systematic/issues/1682)) ([3e33a24](https://github.com/marcusrbrown/systematic/commit/3e33a245ea3f059e6d59e63d62673b2f637f4594))

### Miscellaneous Chores

* **deps:** maintain lockfiles ([#1665](https://github.com/marcusrbrown/systematic/issues/1665)) ([14aaaec](https://github.com/marcusrbrown/systematic/commit/14aaaec681c6fabd2e9f70b15cba9a796dbc5fc9))
* **deps:** update bfra-me/.github to v4.48.0 ([#1676](https://github.com/marcusrbrown/systematic/issues/1676)) ([db9cbb8](https://github.com/marcusrbrown/systematic/commit/db9cbb8ab17016572fd5ced1587ab35eda0bd4a3))
* **dev:** update dependency typebox to v1.4.8 ([#1666](https://github.com/marcusrbrown/systematic/issues/1666)) ([676c763](https://github.com/marcusrbrown/systematic/commit/676c76371bc0d2fd3a3d25fecde717837415d9eb))
* **docs:** count skills and agents with the plugin's own discovery ([#1689](https://github.com/marcusrbrown/systematic/issues/1689)) ([8e45f76](https://github.com/marcusrbrown/systematic/commit/8e45f76a400b43e1151cf8730131223b8f646cb6))
* **opencode:** select the Systematic theme on OpenCode V2 ([#1671](https://github.com/marcusrbrown/systematic/issues/1671)) ([e44cb6f](https://github.com/marcusrbrown/systematic/commit/e44cb6f9a41bdb403a298a2f51f1d2352de70a35))
* remove OCX and the oh-my-opencode profile ([#1688](https://github.com/marcusrbrown/systematic/issues/1688)) ([72fc0bc](https://github.com/marcusrbrown/systematic/commit/72fc0bcb7db023dc8c4fe432d5806e2461c82b86))

## [3.41.2](https://github.com/marcusrbrown/systematic/compare/v3.41.1...v3.41.2) (2026-12-07)

### Build System

* **deps:** update Pi to v1.8.0 ([#1657](https://github.com/marcusrbrown/systematic/issues/1657)) ([bb27d8b](https://github.com/marcusrbrown/systematic/commit/bb27d8bdb2db1f795781def9be46cf190a4f69ff))

### Documentation

* **solutions:** refresh learnings from the 2026-12-06 connect report ([#1654](https://github.com/marcusrbrown/systematic/issues/1654)) ([fd7a95d](https://github.com/marcusrbrown/systematic/commit/fd7a95ddb39cdf82edc16f5f87c1c096dbc2b597))

### Continuous Integration

* **connect:** state what the default-branch guard covers ([#1655](https://github.com/marcusrbrown/systematic/issues/1655)) ([706b6e2](https://github.com/marcusrbrown/systematic/commit/706b6e20bcc783d2c50278e39039da700304eadb))
* **fro-bot:** keep skipped bot events out of the issue concurrency group ([#1662](https://github.com/marcusrbrown/systematic/issues/1662)) ([d0df601](https://github.com/marcusrbrown/systematic/commit/d0df601e3ea5f165f1c039a16c24adc7a7de0729))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.47.0 ([#1660](https://github.com/marcusrbrown/systematic/issues/1660)) ([1636aa7](https://github.com/marcusrbrown/systematic/commit/1636aa761503b74b3c257f7ca60053b93dfa3653))
* **deps:** update dependency @biomejs/biome to v2.6.10 ([#1656](https://github.com/marcusrbrown/systematic/issues/1656)) ([e905691](https://github.com/marcusrbrown/systematic/commit/e905691dbfe6abcc54c54c2ebaf88eaf25c12748))
* **deps:** update fro-bot/agent to v0.163.0 ([#1661](https://github.com/marcusrbrown/systematic/issues/1661)) ([b498b03](https://github.com/marcusrbrown/systematic/commit/b498b031e302ef62cd31a4ad6a413f8195deff9f))

## [3.41.1](https://github.com/marcusrbrown/systematic/compare/v3.41.0...v3.41.1) (2026-12-06)

### Bug Fixes

* **deps:** update js-yaml to v5 ([#1644](https://github.com/marcusrbrown/systematic/issues/1644)) ([2fb0741](https://github.com/marcusrbrown/systematic/commit/2fb07415679e2b4ac88df4dddc26ff3f0067276b))
* **orchestration:** dispatch a fresh child when the host disables session reuse ([#1636](https://github.com/marcusrbrown/systematic/issues/1636)) ([a25b0ce](https://github.com/marcusrbrown/systematic/commit/a25b0ce408ec18c2d8694378ba73416203853ebf))

### Build System

* **dev:** update OpenCode v2 to v2.4.4 ([#1647](https://github.com/marcusrbrown/systematic/issues/1647)) ([1214c0c](https://github.com/marcusrbrown/systematic/commit/1214c0c1a9ac8abcabee5baf213b374ecb47a5c2))

### Documentation

* add a routing scorecard to the trace audit skill ([#1641](https://github.com/marcusrbrown/systematic/issues/1641)) ([108c664](https://github.com/marcusrbrown/systematic/commit/108c6646e8d0501a329de6f90204c1e3300dba24))
* **solutions:** refresh learnings from ce:connect [#1640](https://github.com/marcusrbrown/systematic/issues/1640) ([#1646](https://github.com/marcusrbrown/systematic/issues/1646)) ([785365f](https://github.com/marcusrbrown/systematic/commit/785365f3057290a873991dac1631e0e01e7fe5a3))

### Continuous Integration

* **fro-bot:** route agents through a Systematic profile from FRO_BOT_SYSTEMATIC_CONFIG ([#1637](https://github.com/marcusrbrown/systematic/issues/1637)) ([85f49aa](https://github.com/marcusrbrown/systematic/commit/85f49aab974a70935c4b0a60ee60ca7629697adc))
* **fro-bot:** split release-notes narration so its agent run never holds FRO_BOT_PAT ([#1651](https://github.com/marcusrbrown/systematic/issues/1651)) ([04a5e59](https://github.com/marcusrbrown/systematic/commit/04a5e59aa9b6f93e88edf1edd64f72a85d629f2d))
* **renovate:** keep the docs workspace on js-yaml 4 ([#1648](https://github.com/marcusrbrown/systematic/issues/1648)) ([7ac3104](https://github.com/marcusrbrown/systematic/commit/7ac310450a509578a2c5c8c9416521dc70a849c9))
* **renovate:** open the lockfile maintenance PR immediately ([#1653](https://github.com/marcusrbrown/systematic/issues/1653)) ([0f93e34](https://github.com/marcusrbrown/systematic/commit/0f93e346b29e6f5bafa292ce16daa2a6376edecb))
* **renovate:** regenerate bun.lock for lockfile maintenance ([#1649](https://github.com/marcusrbrown/systematic/issues/1649)) ([aef4709](https://github.com/marcusrbrown/systematic/commit/aef4709625bed16a54df2579d06f25fe37eaa726))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.162.0 ([#1642](https://github.com/marcusrbrown/systematic/issues/1642)) ([f1bda8f](https://github.com/marcusrbrown/systematic/commit/f1bda8f5eda7026d61bdcf22eee1950443ad93d4))

## [3.41.0](https://github.com/marcusrbrown/systematic/compare/v3.40.2...v3.41.0) (2026-12-05)

### Features

* **orchestration:** dispatch children in the background by default ([#1635](https://github.com/marcusrbrown/systematic/issues/1635)) ([a1341d8](https://github.com/marcusrbrown/systematic/commit/a1341d857eedf43f36c8f6ad7369e8f7dd5a95e9))

### Bug Fixes

* **ce-review:** stop path errors from reaching validator and reviewer calls ([#1631](https://github.com/marcusrbrown/systematic/issues/1631)) ([f9a76e7](https://github.com/marcusrbrown/systematic/commit/f9a76e713705bd1a94e94a12fbe760050872bc11))
* **config:** load config from the injected home and config dir in createConfigHandler ([#1629](https://github.com/marcusrbrown/systematic/issues/1629)) ([4f68e83](https://github.com/marcusrbrown/systematic/commit/4f68e8371aa8a4d6ca1193762e18e1b9f973f093))

### Documentation

* **solutions:** record the web search stall, injected-home config reads and fresh re-review reviewers ([#1632](https://github.com/marcusrbrown/systematic/issues/1632)) ([2e857c6](https://github.com/marcusrbrown/systematic/commit/2e857c6a540947e93b94f5b8e26e77bbab733a2e))

### Tests

* **integration:** deny web search in the permissive orchestration-role session ([#1624](https://github.com/marcusrbrown/systematic/issues/1624)) ([8c46f0a](https://github.com/marcusrbrown/systematic/commit/8c46f0a9c2e73f17b2e3076465e8eb77f3215019))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.45.0 ([#1620](https://github.com/marcusrbrown/systematic/issues/1620)) ([3d9080b](https://github.com/marcusrbrown/systematic/commit/3d9080bff79d9fd7ead45ec5893cd04268dccd56))
* **deps:** update bfra-me/.github to v4.46.0 ([#1626](https://github.com/marcusrbrown/systematic/issues/1626)) ([cc32b49](https://github.com/marcusrbrown/systematic/commit/cc32b4960f4df61815f8166294a21c7bf568ba5b))
* **deps:** update fro-bot/agent to v0.161.0 ([#1627](https://github.com/marcusrbrown/systematic/issues/1627)) ([c5e6aeb](https://github.com/marcusrbrown/systematic/commit/c5e6aeb65cf4acc55aef5fa46b831c724a89a447))
* **deps:** update fro-bot/agent to v0.161.1 ([#1633](https://github.com/marcusrbrown/systematic/issues/1633)) ([de93f67](https://github.com/marcusrbrown/systematic/commit/de93f67d5552365cd6377207a3c224066d379bf7))
* **dev:** update dependency playwright to v1.65.2 ([#1634](https://github.com/marcusrbrown/systematic/issues/1634)) ([722eedc](https://github.com/marcusrbrown/systematic/commit/722eedcd41267f08a730a18c598759e2242ba612))

## [3.40.2](https://github.com/marcusrbrown/systematic/compare/v3.40.1...v3.40.2) (2026-12-04)

### Bug Fixes

* **frontmatter:** accept a closing delimiter at end of file in parseFrontmatter ([#1618](https://github.com/marcusrbrown/systematic/issues/1618)) ([5311920](https://github.com/marcusrbrown/systematic/commit/53119202c94634eb3aa4d106b762bcfcca5b27da))
* **skills:** dispatch fresh reviewers on a ce:review re-review ([#1621](https://github.com/marcusrbrown/systematic/issues/1621)) ([7d0369f](https://github.com/marcusrbrown/systematic/commit/7d0369f74ef41c66de7f9c0b8c74b2ae2231d0b7))

### Build System

* **deps:** update Pi to v1.7.0 ([#1594](https://github.com/marcusrbrown/systematic/issues/1594)) ([c02d8a8](https://github.com/marcusrbrown/systematic/commit/c02d8a863ad7d006f214d4fe701c23a5d02f5f63))

### Documentation

* **architecture:** describe Connect's failed-reply upload, visibility recheck and trace input ([#1615](https://github.com/marcusrbrown/systematic/issues/1615)) ([765b2e6](https://github.com/marcusrbrown/systematic/commit/765b2e6cdaccf0dbaa37052b516f0d61e63ece96))
* refresh learnings that no longer match the code ([#1610](https://github.com/marcusrbrown/systematic/issues/1610)) ([e61ffe1](https://github.com/marcusrbrown/systematic/commit/e61ffe1104b68c83e6065fcf223213b57000a3bb))
* refresh learnings that no longer match the code (ce:connect [#1613](https://github.com/marcusrbrown/systematic/issues/1613)) ([#1614](https://github.com/marcusrbrown/systematic/issues/1614)) ([8849be7](https://github.com/marcusrbrown/systematic/commit/8849be7b2f7a87eca6f001d6e4a9aa7871b13488))
* refresh learnings that no longer match the code (ce:connect fro-bot/agent[#2505](https://github.com/marcusrbrown/systematic/issues/2505)) ([#1617](https://github.com/marcusrbrown/systematic/issues/1617)) ([ebff372](https://github.com/marcusrbrown/systematic/commit/ebff372ec6ad5a82d200741cfe424cfd764cd6b2))

### Miscellaneous Chores

* **deps:** update actions/setup-node action to v7.2.0 ([#1603](https://github.com/marcusrbrown/systematic/issues/1603)) ([16d576a](https://github.com/marcusrbrown/systematic/commit/16d576aff14ad37337f58390152c7b96268750a6))
* **deps:** update dependency vite to ~8.4.0 ([#1574](https://github.com/marcusrbrown/systematic/issues/1574)) ([e1643cd](https://github.com/marcusrbrown/systematic/commit/e1643cd452ce0a94732d47f02a4744fb4fa5fa49))
* **deps:** update fro-bot/agent to v0.159.0 ([#1611](https://github.com/marcusrbrown/systematic/issues/1611)) ([245e9df](https://github.com/marcusrbrown/systematic/commit/245e9df25be889ad6213aae2ba3aabb858a6fae5))
* **deps:** update fro-bot/agent to v0.160.0 ([#1619](https://github.com/marcusrbrown/systematic/issues/1619)) ([7c7a4fd](https://github.com/marcusrbrown/systematic/commit/7c7a4fde533b5fbd39eff14267b367b2d75fe25a))

## [3.40.1](https://github.com/marcusrbrown/systematic/compare/v3.40.0...v3.40.1) (2026-12-02)

### Bug Fixes

* **agents:** give explorer and oracle the tools they are used with, and keep dispatch with the orchestrator ([#1607](https://github.com/marcusrbrown/systematic/issues/1607)) ([6f07c6b](https://github.com/marcusrbrown/systematic/commit/6f07c6b495e10f0e8b76be24b965210d8efc282b))

### Build System

* **dev:** update OpenCode v2 to v2.4.3 ([#1609](https://github.com/marcusrbrown/systematic/issues/1609)) ([b1d59c8](https://github.com/marcusrbrown/systematic/commit/b1d59c86b62364dd5f05a0b88a42f2ca18520629))

## [3.40.0](https://github.com/marcusrbrown/systematic/compare/v3.39.0...v3.40.0) (2026-12-02)

### Features

* ship a native orchestrator and its specialist roles on OpenCode ([#1595](https://github.com/marcusrbrown/systematic/issues/1595)) ([c10b564](https://github.com/marcusrbrown/systematic/commit/c10b564b31c83630672afbccb0014563c95da499))

### Bug Fixes

* **agents:** give each review and document-review persona the closed values its findings must use ([#1602](https://github.com/marcusrbrown/systematic/issues/1602)) ([a1a7e4c](https://github.com/marcusrbrown/systematic/commit/a1a7e4cdf8b66a1fcb3ce3a00d4244eb7eeec237))
* let an agent's skills list win over an earlier skill rule on OpenCode v1, as it does on v2 ([#1592](https://github.com/marcusrbrown/systematic/issues/1592)) ([2e99644](https://github.com/marcusrbrown/systematic/commit/2e996448c68a7b4f4b9d1780ad6f5361446c799a))
* **pi:** give a pi-subagents child no Systematic bootstrap ([#1586](https://github.com/marcusrbrown/systematic/issues/1586)) ([2ea3abe](https://github.com/marcusrbrown/systematic/commit/2ea3abe16d7cf0db221271d8daa8a1e362a973cb))
* **security:** override cross-spawn to 7.1.x to remediate GHSA-ghv9-86vm-4v8m ([#1604](https://github.com/marcusrbrown/systematic/issues/1604)) ([e27f98e](https://github.com/marcusrbrown/systematic/commit/e27f98e53698f71dc5d319062bbe9770f9ea2912))

### Tests

* name the v2 host at every v2 suite fixture, and seed the eval's project .opencode ([#1601](https://github.com/marcusrbrown/systematic/issues/1601)) ([cbb24ae](https://github.com/marcusrbrown/systematic/commit/cbb24ae90d9bfb41fa20d6dac6b3c44fb38934d8))
* seed v1 host fixtures so the host never cold-installs its plugin package ([#1599](https://github.com/marcusrbrown/systematic/issues/1599)) ([8b8a72b](https://github.com/marcusrbrown/systematic/commit/8b8a72b7f634c7c22693399bf64adcd47ca30cc1))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.44.0 ([#1596](https://github.com/marcusrbrown/systematic/issues/1596)) ([3b25d9d](https://github.com/marcusrbrown/systematic/commit/3b25d9d3cc6d4673f5a42cee287f9b9851b07178))
* **deps:** update fro-bot/agent to v0.157.1 ([#1588](https://github.com/marcusrbrown/systematic/issues/1588)) ([62421c3](https://github.com/marcusrbrown/systematic/commit/62421c3e8ed987f7ebe7b14e8939e31cd5138ef3))
* **deps:** update fro-bot/agent to v0.158.0 ([#1591](https://github.com/marcusrbrown/systematic/issues/1591)) ([4e120a7](https://github.com/marcusrbrown/systematic/commit/4e120a788c4e3480130bd9bbeb4974c7ffa430f5))
* **deps:** update fro-bot/agent to v0.158.1 ([#1593](https://github.com/marcusrbrown/systematic/issues/1593)) ([1ba33d8](https://github.com/marcusrbrown/systematic/commit/1ba33d87f004379a98f222cd734611d04fb9ec4a))
* **dev:** update dependency @types/node to v24.19.4 ([#1560](https://github.com/marcusrbrown/systematic/issues/1560)) ([f19e2d6](https://github.com/marcusrbrown/systematic/commit/f19e2d64619b11bcc064ee46d1e7e2119233acdc))
* **release:** v3.39.1 ([12d1885](https://github.com/marcusrbrown/systematic/commit/12d188508becaee5d4c23ff4c1292c9e794b83b6))

## [3.39.0](https://github.com/marcusrbrown/systematic/compare/v3.38.8...v3.39.0) (2026-11-30)

### Features

* **skills:** choose a re-review's conditional reviewers from what changed since the last review ([#1581](https://github.com/marcusrbrown/systematic/issues/1581)) ([124a29f](https://github.com/marcusrbrown/systematic/commit/124a29f51144d6d4fa29bec8920a7ad9c2f22dd4))

### Bug Fixes

* **skills:** give slfg's parallel agents the dispatch-results section a subagent no longer receives ([#1585](https://github.com/marcusrbrown/systematic/issues/1585)) ([9521fe2](https://github.com/marcusrbrown/systematic/commit/9521fe25d285b1a2ef641d843b38bd7d98cca8f9))
* **skills:** stop a dispatched subagent from loading using-systematic as its first act ([#1583](https://github.com/marcusrbrown/systematic/issues/1583)) ([58edb84](https://github.com/marcusrbrown/systematic/commit/58edb84afe60bb725f1562bdee2337bfaf1aa203))

### Build System

* **deps:** update Pi to v1.6.1 ([#1562](https://github.com/marcusrbrown/systematic/issues/1562)) ([28eab7e](https://github.com/marcusrbrown/systematic/commit/28eab7ea412ac1595ae3c46872c8bfb21a36cbfe))

### Documentation

* add a trace recipe for sizing the tool definitions a model call is offered ([#1578](https://github.com/marcusrbrown/systematic/issues/1578)) ([8d224b3](https://github.com/marcusrbrown/systematic/commit/8d224b333bc23c4d768be0283ddb3aa09ff65170))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.155.1 ([#1577](https://github.com/marcusrbrown/systematic/issues/1577)) ([29a578b](https://github.com/marcusrbrown/systematic/commit/29a578b2963bf918479d5b219eb2dd40719702d3))
* **deps:** update fro-bot/agent to v0.156.0 ([#1579](https://github.com/marcusrbrown/systematic/issues/1579)) ([7ea27a4](https://github.com/marcusrbrown/systematic/commit/7ea27a485483e5d8249352db080689bf6ae528cc))
* **deps:** update fro-bot/agent to v0.156.1 ([#1582](https://github.com/marcusrbrown/systematic/issues/1582)) ([0cf9a17](https://github.com/marcusrbrown/systematic/commit/0cf9a177410e53823712f1f1cb673a33b4ddc141))
* **deps:** update fro-bot/agent to v0.157.0 ([#1584](https://github.com/marcusrbrown/systematic/issues/1584)) ([7ea940c](https://github.com/marcusrbrown/systematic/commit/7ea940c0c0040d06381da7e47ac12b6421624195))

## [3.38.8](https://github.com/marcusrbrown/systematic/compare/v3.38.7...v3.38.8) (2026-11-29)

### Bug Fixes

* give Systematic's bootstrap only to primary sessions on OpenCode ([#1576](https://github.com/marcusrbrown/systematic/issues/1576)) ([c3d68d6](https://github.com/marcusrbrown/systematic/commit/c3d68d6767e709407f3bb61f449876378508130d))
* **skills:** put the reviewer return's closed values where ce:review dispatches, and name the files each stage must read ([#1573](https://github.com/marcusrbrown/systematic/issues/1573)) ([c027021](https://github.com/marcusrbrown/systematic/commit/c02702147bdd373d72bd32204f878ca4b68380b2))

### Build System

* **dev:** update OpenCode v2 to v2.4.2 ([#1566](https://github.com/marcusrbrown/systematic/issues/1566)) ([a8425a1](https://github.com/marcusrbrown/systematic/commit/a8425a1d2ed24cb7337568e77d04bc3e8888be53))

## [3.38.7](https://github.com/marcusrbrown/systematic/compare/v3.38.6...v3.38.7) (2026-11-29)

### Bug Fixes

* keep a tool's final deny effective on OpenCode v1 when another permission name can match it ([#1571](https://github.com/marcusrbrown/systematic/issues/1571)) ([a3d6d71](https://github.com/marcusrbrown/systematic/commit/a3d6d71e95fbf3a7c192e66b752146c017623705))
* let a later permission layer win, by keeping an agent's rules in written order ([#1564](https://github.com/marcusrbrown/systematic/issues/1564)) ([a230c71](https://github.com/marcusrbrown/systematic/commit/a230c716f7a356411762cf39f4610430c438cd0a))
* lower v1 permission rules when a wildcard name matches no other name ([#1570](https://github.com/marcusrbrown/systematic/issues/1570)) ([fbe96e4](https://github.com/marcusrbrown/systematic/commit/fbe96e425423b6d0ad3bef8b0c221dbfa3741b98))
* stop offering review agents the write, dispatch and skill tools on OpenCode ([#1561](https://github.com/marcusrbrown/systematic/issues/1561)) ([e8b4469](https://github.com/marcusrbrown/systematic/commit/e8b4469ad1f60464c06b7b3b172b549b4c1add8f))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.153.0 ([#1559](https://github.com/marcusrbrown/systematic/issues/1559)) ([5945502](https://github.com/marcusrbrown/systematic/commit/594550289c2bade17a72114dc3775ca3525d9e71))
* **deps:** update fro-bot/agent to v0.154.0 ([#1569](https://github.com/marcusrbrown/systematic/issues/1569)) ([0d70356](https://github.com/marcusrbrown/systematic/commit/0d70356be22b174d478196701d3b2339b6b996fb))
* **deps:** update fro-bot/agent to v0.155.0 ([#1572](https://github.com/marcusrbrown/systematic/issues/1572)) ([fb34d24](https://github.com/marcusrbrown/systematic/commit/fb34d240d49b93e324e2f48ffbab02cd801cdeda))
* **dev:** update dependency @types/node to v24.19.3 ([#1558](https://github.com/marcusrbrown/systematic/issues/1558)) ([d86563b](https://github.com/marcusrbrown/systematic/commit/d86563b54d33f144228db5c9c6ccc72307288bb5))

## [3.38.6](https://github.com/marcusrbrown/systematic/compare/v3.38.5...v3.38.6) (2026-11-28)

### Bug Fixes

* **skills:** state the reviewer return's closed values once, next to the example ([#1554](https://github.com/marcusrbrown/systematic/issues/1554)) ([969ad70](https://github.com/marcusrbrown/systematic/commit/969ad706f6b294e32d1698e100418c341437ba3b))

### Documentation

* add a repo-local skill for auditing agent traces ([#1552](https://github.com/marcusrbrown/systematic/issues/1552)) ([1623b5f](https://github.com/marcusrbrown/systematic/commit/1623b5f0fe108b426c0998861c85235e31d77f47))

### Continuous Integration

* **fro-bot:** align local workflows with harness-tools parity ([#1551](https://github.com/marcusrbrown/systematic/issues/1551)) ([386838a](https://github.com/marcusrbrown/systematic/commit/386838a08683fc69527606d430404092befc9666))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.152.0 ([#1555](https://github.com/marcusrbrown/systematic/issues/1555)) ([6d0d2ab](https://github.com/marcusrbrown/systematic/commit/6d0d2abac1359019beb8ccad165994faecee5af3))

## [3.38.5](https://github.com/marcusrbrown/systematic/compare/v3.38.4...v3.38.5) (2026-11-28)

### Bug Fixes

* **skills:** admit a lane hazard into a plan only if it bites at the current pin ([#1548](https://github.com/marcusrbrown/systematic/issues/1548)) ([62b1dac](https://github.com/marcusrbrown/systematic/commit/62b1daca712662c510646aa4ffba8f0c2d88c496))

### Documentation

* admit a plan hazard only if it bites at the current pin ([#1547](https://github.com/marcusrbrown/systematic/issues/1547)) ([a75c237](https://github.com/marcusrbrown/systematic/commit/a75c237f15e275b920a429ebef6962a7e16f7903))

### Continuous Integration

* **fro-bot:** route dispatched prompts to a branch and pull request ([#1543](https://github.com/marcusrbrown/systematic/issues/1543)) ([219e213](https://github.com/marcusrbrown/systematic/commit/219e21340bbd15f5d8a9eff41feced285ae8dd16))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.43.1 ([#1550](https://github.com/marcusrbrown/systematic/issues/1550)) ([eeaca9f](https://github.com/marcusrbrown/systematic/commit/eeaca9f083fdabbb1266bd9689956123d857813c))
* **deps:** update dependency @biomejs/biome to v2.6.9 ([#1546](https://github.com/marcusrbrown/systematic/issues/1546)) ([5cbed7a](https://github.com/marcusrbrown/systematic/commit/5cbed7ad8871bd145b28a3554821452ff695c3b4))
* **deps:** update fro-bot/agent to v0.151.0 ([#1545](https://github.com/marcusrbrown/systematic/issues/1545)) ([3485f2a](https://github.com/marcusrbrown/systematic/commit/3485f2af4203907ba43cc060b54ba229a31af1b5))

## [3.38.4](https://github.com/marcusrbrown/systematic/compare/v3.38.3...v3.38.4) (2026-11-27)

### Bug Fixes

* **opencode-v2:** name the 2.4 background-result report a subagent answer arrives in ([#1537](https://github.com/marcusrbrown/systematic/issues/1537)) ([50ad731](https://github.com/marcusrbrown/systematic/commit/50ad731f254244c35e1109f7a512778062599beb))

### Build System

* **dev:** refresh npm to patch bundled advisories ([#1539](https://github.com/marcusrbrown/systematic/issues/1539)) ([6f8fccf](https://github.com/marcusrbrown/systematic/commit/6f8fccfe041b63ea2836e53f1ed9ea784d3cdbaf))
* **dev:** update OpenCode v2 to v2.4.0 ([#1534](https://github.com/marcusrbrown/systematic/issues/1534)) ([e618ee6](https://github.com/marcusrbrown/systematic/commit/e618ee6c51e579e15dbea3b39084e29bd8d30cc4))

### Tests

* point the missing v2 binary hint at the locked platform binary CI installs ([#1535](https://github.com/marcusrbrown/systematic/issues/1535)) ([0e12877](https://github.com/marcusrbrown/systematic/commit/0e12877024dd86e2017505b6bd024b1dae9961c3))
* wait for the plugin and accept the 2.4 subagent report in the v2 host tests ([#1536](https://github.com/marcusrbrown/systematic/issues/1536)) ([2ef2cc0](https://github.com/marcusrbrown/systematic/commit/2ef2cc01abe1d7ccd56d126fe5fa2fc295ca9ec9))

### Continuous Integration

* **fro-bot:** accept the remaining unshippable advisories and drop the ones that left the scan ([#1531](https://github.com/marcusrbrown/systematic/issues/1531)) ([bd15105](https://github.com/marcusrbrown/systematic/commit/bd151050ee9b93ed7904b712063ed835af223f6f))

### Miscellaneous Chores

* **deps:** clear the docs and dev-tool advisories that newer in-range releases fix ([#1530](https://github.com/marcusrbrown/systematic/issues/1530)) ([bd6c501](https://github.com/marcusrbrown/systematic/commit/bd6c501815986a586001c08a2a8b2f6663cb9992))
* **deps:** update dependency dompurify to ~3.5.0 ([#1521](https://github.com/marcusrbrown/systematic/issues/1521)) ([00965bf](https://github.com/marcusrbrown/systematic/commit/00965bf0c0e0db0d8072a22e0bbf58894f135c93))
* **deps:** update fro-bot/agent to v0.150.0 ([#1538](https://github.com/marcusrbrown/systematic/issues/1538)) ([a6ba364](https://github.com/marcusrbrown/systematic/commit/a6ba364a1e93082cd03b5ede0702bf0da7536606))

## [3.38.3](https://github.com/marcusrbrown/systematic/compare/v3.38.2...v3.38.3) (2026-11-26)

### Bug Fixes

* **connect:** keep the reply of a family the skill could not use, so a degraded run can be classified ([#1519](https://github.com/marcusrbrown/systematic/issues/1519)) ([bb8daab](https://github.com/marcusrbrown/systematic/commit/bb8daab3e1232b663a6efaaed4c669e62446d5ae))

### Documentation

* record the caller pin bump and version-from-changelog runs, and complete both connect plans ([#1523](https://github.com/marcusrbrown/systematic/issues/1523)) ([13e5c3b](https://github.com/marcusrbrown/systematic/commit/13e5c3bfb39e4c9c537426fc5410d4656893c7be))

### Continuous Integration

* **fro-bot:** take CI Docs Build as the docs evidence when docs:verify cannot run in isolation ([#1525](https://github.com/marcusrbrown/systematic/issues/1525)) ([02502fa](https://github.com/marcusrbrown/systematic/commit/02502faf746f8c5db21b0f9f854773afbfdbc7cd))
* install the v2 OpenCode CLI from a committed lockfile so every package is hash-checked ([#1528](https://github.com/marcusrbrown/systematic/issues/1528)) ([d3665c4](https://github.com/marcusrbrown/systematic/commit/d3665c4d418b4e7a47cac37658e7731de2eabbc6))
* send Fro Bot run traces to the collector ([#1532](https://github.com/marcusrbrown/systematic/issues/1532)) ([7ba95d3](https://github.com/marcusrbrown/systematic/commit/7ba95d36d4e85b2b6daf07555da48cb560d58547))

### Miscellaneous Chores

* **biome:** skip the complexity rule outside shipped code and stop linting the Claude Code build ([#1526](https://github.com/marcusrbrown/systematic/issues/1526)) ([b384bc8](https://github.com/marcusrbrown/systematic/commit/b384bc8d32e86cce79ae6be3c938cf0a8381c5be))
* **deps:** update fro-bot/agent to v0.149.1 ([#1524](https://github.com/marcusrbrown/systematic/issues/1524)) ([bc580cb](https://github.com/marcusrbrown/systematic/commit/bc580cb9745515a38ea65bfd528b37670bc4e5f6))
* **deps:** update fro-bot/agent to v0.149.2 ([#1527](https://github.com/marcusrbrown/systematic/issues/1527)) ([52645b0](https://github.com/marcusrbrown/systematic/commit/52645b01b646fdbb4baa54754c1a945d540a5908))

## [3.38.2](https://github.com/marcusrbrown/systematic/compare/v3.38.1...v3.38.2) (2026-11-25)

### Bug Fixes

* **connect:** run the release a callee commit names, read from its own changelog ([#1515](https://github.com/marcusrbrown/systematic/issues/1515)) ([7604412](https://github.com/marcusrbrown/systematic/commit/7604412bfe49f382644af3fff3624885e666e52e))

### Documentation

* say skills that already have a namespace keep it ([#1518](https://github.com/marcusrbrown/systematic/issues/1518)) ([4d500d7](https://github.com/marcusrbrown/systematic/commit/4d500d7304f58f4e438957179c97929f00ea8494))

### Tests

* check the bootstrap ReDoS guard by how it scales, not by a fixed time limit ([#1512](https://github.com/marcusrbrown/systematic/issues/1512)) ([c45f5c8](https://github.com/marcusrbrown/systematic/commit/c45f5c877cf211f2734f694b0862db4e22da4e0b))

### Continuous Integration

* **deps:** update Systematic to v3.38.1 ([#1511](https://github.com/marcusrbrown/systematic/issues/1511)) ([e57c2cd](https://github.com/marcusrbrown/systematic/commit/e57c2cd3eee8be19f11410d568b19419b93e49cb))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.148.0 ([#1513](https://github.com/marcusrbrown/systematic/issues/1513)) ([85c178f](https://github.com/marcusrbrown/systematic/commit/85c178fd5d5b73eaa1ecd73ea31fe0f1d38c69f9))
* **deps:** update fro-bot/agent to v0.149.0 ([#1520](https://github.com/marcusrbrown/systematic/issues/1520)) ([4945e57](https://github.com/marcusrbrown/systematic/commit/4945e57cda0e3562d20e7ec044a25bade86abe79))

## [3.38.1](https://github.com/marcusrbrown/systematic/compare/v3.38.0...v3.38.1) (2026-11-24)

### Bug Fixes

* **connect:** print the revision on imported candidates so a decision binds to it ([#1507](https://github.com/marcusrbrown/systematic/issues/1507)) ([48ea05e](https://github.com/marcusrbrown/systematic/commit/48ea05ead56833c1c9a499d7e7618b2d66a862e9))
* **opencode-v2:** keep the full skill result across a host restart ([#1500](https://github.com/marcusrbrown/systematic/issues/1500)) ([af68367](https://github.com/marcusrbrown/systematic/commit/af68367cee12016a7f63f3dfa92829fcc989e06c))
* pass a trimmed OPENCODE_CONFIG_DIR to skill discovery, and say how it differs from OpenCode v2 ([#1492](https://github.com/marcusrbrown/systematic/issues/1492)) ([7e29988](https://github.com/marcusrbrown/systematic/commit/7e299885d310b444fcbde8d5ff5767bd5bf11428))

### Build System

* **deps:** update Pi to v1.6.0 ([#1503](https://github.com/marcusrbrown/systematic/issues/1503)) ([2304689](https://github.com/marcusrbrown/systematic/commit/2304689234c9de2b6de4af5d153fa3c7926ac3dd))

### Documentation

* point the root CLI and host-contract inventories at their sources ([#1498](https://github.com/marcusrbrown/systematic/issues/1498)) ([b9d53f8](https://github.com/marcusrbrown/systematic/commit/b9d53f8bdefb8f74802f993b968242c20ad842bf))
* record live runs of the reusable ce:connect workflow from fro-bot/agent ([#1504](https://github.com/marcusrbrown/systematic/issues/1504)) ([fb50489](https://github.com/marcusrbrown/systematic/commit/fb504897e809c4f93a3644f765e39426fb1465ab))

### Tests

* expand a ~/ bootstrap file against a temp home instead of the developer's ([#1495](https://github.com/marcusrbrown/systematic/issues/1495)) ([b6f7e67](https://github.com/marcusrbrown/systematic/commit/b6f7e6703ac0b941bfe3dcd26931b06194175e9b))
* keep temp paths out of the diff-handoff fixture's shell scripts ([#1497](https://github.com/marcusrbrown/systematic/issues/1497)) ([f0f5f39](https://github.com/marcusrbrown/systematic/commit/f0f5f39353b16916e69107b095399448faa2ff5d))

### Continuous Integration

* **deps:** update Systematic to v3.38.0 ([#1493](https://github.com/marcusrbrown/systematic/issues/1493)) ([19ee54f](https://github.com/marcusrbrown/systematic/commit/19ee54f3bf10ae1d1a2873b5652fe797d80f082e))
* **release:** stop the release preview clone racing background git maintenance ([#1510](https://github.com/marcusrbrown/systematic/issues/1510)) ([8ba593e](https://github.com/marcusrbrown/systematic/commit/8ba593ecf58740e19df47baf4b787e8f1136b0b4))

### Code Refactoring

* **opencode-v2:** keep skill storage deadlines class-free ([#1505](https://github.com/marcusrbrown/systematic/issues/1505)) ([2b061cd](https://github.com/marcusrbrown/systematic/commit/2b061cd603b7622f3a8cadf9ef58fb70a67f858a))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.147.1 ([#1496](https://github.com/marcusrbrown/systematic/issues/1496)) ([4e815f7](https://github.com/marcusrbrown/systematic/commit/4e815f7855f48c24eace7e1c5ba09c1af4a5932c))
* **deps:** update fro-bot/agent to v0.147.2 ([#1502](https://github.com/marcusrbrown/systematic/issues/1502)) ([d003126](https://github.com/marcusrbrown/systematic/commit/d003126649f79d8899326517fe4cd178cd0c5ba8))
* **deps:** update github/codeql-action action to v4.39.5 ([#1509](https://github.com/marcusrbrown/systematic/issues/1509)) ([e6f4b7b](https://github.com/marcusrbrown/systematic/commit/e6f4b7bb61e3d319f35586cc7008f30990dd8e3c))

## [3.38.0](https://github.com/marcusrbrown/systematic/compare/v3.37.0...v3.38.0) (2026-11-22)

### Features

* **connect:** tell the researcher when a project pins a dependency another checkout holds at a different version ([#1487](https://github.com/marcusrbrown/systematic/issues/1487)) ([3248d6c](https://github.com/marcusrbrown/systematic/commit/3248d6c1acb10e40a2a3d65f056842b566dde7f8))

### Bug Fixes

* read user config from $XDG_CONFIG_HOME/opencode when it is set, as OpenCode does ([#1490](https://github.com/marcusrbrown/systematic/issues/1490)) ([d2f7739](https://github.com/marcusrbrown/systematic/commit/d2f77398d82134ec219969c1de6b8280762b082f))

### Build System

* **deps:** update OpenCode v2 to v2.3.1 ([#1480](https://github.com/marcusrbrown/systematic/issues/1480)) ([366d040](https://github.com/marcusrbrown/systematic/commit/366d0404ee3d26740e31193de7961d5c49264235))
* **dev:** update OpenCode to v1.19.6 ([#1473](https://github.com/marcusrbrown/systematic/issues/1473)) ([06b878a](https://github.com/marcusrbrown/systematic/commit/06b878a1d88209e80fa5d81818e18b683121ddb4))

### Tests

* **connect:** stop checking the finished evaluation's host against the rolling pin ([#1484](https://github.com/marcusrbrown/systematic/issues/1484)) ([368a26b](https://github.com/marcusrbrown/systematic/commit/368a26be7d8fe832fd49800a8485fe9e9aa7188e))

### Continuous Integration

* **content-integrity:** stop failing the gate on docs/solutions line citations ([#1488](https://github.com/marcusrbrown/systematic/issues/1488)) ([1099960](https://github.com/marcusrbrown/systematic/commit/10999602946978e3272f1c7b00b0e7f2eda5ecd4))
* **deps:** update Systematic to v3.37.0 ([#1479](https://github.com/marcusrbrown/systematic/issues/1479)) ([32047f3](https://github.com/marcusrbrown/systematic/commit/32047f3850ac959fa292d8e549f29fa7724404e3))
* **renovate:** scope OpenCode v1 and v2 pin bumps as dev updates ([#1486](https://github.com/marcusrbrown/systematic/issues/1486)) ([6dded5d](https://github.com/marcusrbrown/systematic/commit/6dded5d5106c615d6a66e50e53e9ce51352f80cf))

### Miscellaneous Chores

* **deps:** update github/codeql-action action to v4.39.4 ([#1475](https://github.com/marcusrbrown/systematic/issues/1475)) ([8a5899e](https://github.com/marcusrbrown/systematic/commit/8a5899e9c161f32df82e6c120502f4e56fc91bbc))

## [3.37.0](https://github.com/marcusrbrown/systematic/compare/v3.36.0...v3.37.0) (2026-11-20)

### Features

* **connect:** let other repositories call the scheduled ce:connect workflow ([#1476](https://github.com/marcusrbrown/systematic/issues/1476)) ([d26ae35](https://github.com/marcusrbrown/systematic/commit/d26ae352be27919df0912628b9d2ab73180cf8a7))

### Documentation

* **solutions:** record the reusable workflow callee contract, cross-repo run provenance, pinned-helper rollout skew and cross-owner probing ([#1478](https://github.com/marcusrbrown/systematic/issues/1478)) ([5a3bc08](https://github.com/marcusrbrown/systematic/commit/5a3bc08d140032af6e7b2b43cb6d13986a7f933e))

### Continuous Integration

* **deps:** update Systematic to v3.36.0 ([#1474](https://github.com/marcusrbrown/systematic/issues/1474)) ([122017c](https://github.com/marcusrbrown/systematic/commit/122017ce75478b356f2e00021cbad3e16d20de98))

## [3.36.0](https://github.com/marcusrbrown/systematic/compare/v3.35.3...v3.36.0) (2026-11-20)

### Features

* **connect:** flag learnings whose claims no longer match the code ([#1464](https://github.com/marcusrbrown/systematic/issues/1464)) ([caf0707](https://github.com/marcusrbrown/systematic/commit/caf070769edf90e7d58193410bdf60832eb8b245))

### Bug Fixes

* **connect:** settle report ticks and decisions only for the candidate revision they were made against ([#1468](https://github.com/marcusrbrown/systematic/issues/1468)) ([d672cf5](https://github.com/marcusrbrown/systematic/commit/d672cf5cd2b87b52e0954f10211438f0ef7d38a4))

### Documentation

* repair OpenCode v2 delegated-search citations ([#1469](https://github.com/marcusrbrown/systematic/issues/1469)) ([fc980af](https://github.com/marcusrbrown/systematic/commit/fc980af2cd3dbff62560cd010363e0fa948e874e))
* **solutions:** record binding connect decisions to a content revision, the pinned-renderer rollout and report budgeting ([#1471](https://github.com/marcusrbrown/systematic/issues/1471)) ([42ff97e](https://github.com/marcusrbrown/systematic/commit/42ff97ed691a14f06837369fe4464cb100d54f81))
* **solutions:** record the v2 skill restore that broke the prompt-cache prefix ([#1466](https://github.com/marcusrbrown/systematic/issues/1466)) ([9b5dce8](https://github.com/marcusrbrown/systematic/commit/9b5dce8bd43f28149748545f3d5d24d7fab9590e)), closes [#1459](https://github.com/marcusrbrown/systematic/issues/1459)

### Continuous Integration

* **deps:** update Systematic to v3.35.3 ([#1462](https://github.com/marcusrbrown/systematic/issues/1462)) ([5e1ed08](https://github.com/marcusrbrown/systematic/commit/5e1ed087b8404f926a443f1cf83b57b679826a52))

### Miscellaneous Chores

* **deps:** update ossf/scorecard-action action to v2.6.0 ([#1458](https://github.com/marcusrbrown/systematic/issues/1458)) ([13c71ef](https://github.com/marcusrbrown/systematic/commit/13c71ef35ac1f58ccd63422b615348b6ce7489fa))

## [3.35.3](https://github.com/marcusrbrown/systematic/compare/v3.35.2...v3.35.3) (2026-11-19)

### Bug Fixes

* **v2:** keep the host's result shape when restoring skill output ([#1459](https://github.com/marcusrbrown/systematic/issues/1459)) ([4ab4f6e](https://github.com/marcusrbrown/systematic/commit/4ab4f6e0eb158ac33a7412690802337f3ae8e7fa))

### Continuous Integration

* **deps:** update Systematic to v3.35.2 ([#1454](https://github.com/marcusrbrown/systematic/issues/1454)) ([2f08ef5](https://github.com/marcusrbrown/systematic/commit/2f08ef55e860d45fdcec92b71c35e50151f25d46))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.146.0 ([#1455](https://github.com/marcusrbrown/systematic/issues/1455)) ([16853e8](https://github.com/marcusrbrown/systematic/commit/16853e805470d7e00329acd2e05fbdfa54a8299e))

## [3.35.2](https://github.com/marcusrbrown/systematic/compare/v3.35.1...v3.35.2) (2026-11-18)

### Bug Fixes

* **ce-review:** state the one-path diff rule literally in reviewer and CE agent prompts ([#1451](https://github.com/marcusrbrown/systematic/issues/1451)) ([cff99e6](https://github.com/marcusrbrown/systematic/commit/cff99e674113ef7036eb7f057beef808630adeda))
* keep permission-mode rules in the Claude Code profile, budget the v2 profile, and ban range diffs in validators ([#1453](https://github.com/marcusrbrown/systematic/issues/1453)) ([b6be38a](https://github.com/marcusrbrown/systematic/commit/b6be38aa7d3f5e866c866e61ebf33a0ab12e7662))

### Continuous Integration

* **deps:** update Systematic to v3.35.1 ([#1448](https://github.com/marcusrbrown/systematic/issues/1448)) ([035cd24](https://github.com/marcusrbrown/systematic/commit/035cd24e7d5d24150da23bcaedce1b02dad0b64d))

### Miscellaneous Chores

* **deps:** update actions/create-github-app-token action to v3.4.0 ([#1450](https://github.com/marcusrbrown/systematic/issues/1450)) ([08671b2](https://github.com/marcusrbrown/systematic/commit/08671b24b218e28bc7a214e56f42205f672dbe50))
* **deps:** update dependency @biomejs/biome to v2.6.8 ([#1449](https://github.com/marcusrbrown/systematic/issues/1449)) ([5af4f12](https://github.com/marcusrbrown/systematic/commit/5af4f129ddd44307c90ee98e3e7f001a0174cb9a))
* **deps:** update fro-bot/agent to v0.145.2 ([#1440](https://github.com/marcusrbrown/systematic/issues/1440)) ([7d9fc70](https://github.com/marcusrbrown/systematic/commit/7d9fc70468491ee8bb70a3f48b668658d6e38b38))

## [3.35.1](https://github.com/marcusrbrown/systematic/compare/v3.35.0...v3.35.1) (2026-11-18)

### Bug Fixes

* make ce:work dispatch harness-neutral and settle errored continuations and report bodies ([#1447](https://github.com/marcusrbrown/systematic/issues/1447)) ([f3c6711](https://github.com/marcusrbrown/systematic/commit/f3c67112b106f9b9b149d1430e4f9d353ba520d2))
* wait for and continue background subagents in the orchestrating skills ([#1442](https://github.com/marcusrbrown/systematic/issues/1442)) ([25c960a](https://github.com/marcusrbrown/systematic/commit/25c960abdebda751232c4a39f21cb79ad44eee81))

### Build System

* **deps:** update OpenCode v2 to v2.3.0 ([#1429](https://github.com/marcusrbrown/systematic/issues/1429)) ([d04879a](https://github.com/marcusrbrown/systematic/commit/d04879a3a6608b28e1b9b2708fe0dc57eca8aebb))

### Tests

* make the v2 host-contract bootstrap proof and pin guard version-neutral ([#1444](https://github.com/marcusrbrown/systematic/issues/1444)) ([96aa711](https://github.com/marcusrbrown/systematic/commit/96aa711caac9cbbf69a144da5f0492be0bf9ccdc))
* wait for background subagent reports in the v2 host contract ([#1438](https://github.com/marcusrbrown/systematic/issues/1438)) ([3859674](https://github.com/marcusrbrown/systematic/commit/3859674fe8784dbfcece63fee7d1bc2745808717))

### Continuous Integration

* **connect:** run the connect agent under isolate-agent ([#1441](https://github.com/marcusrbrown/systematic/issues/1441)) ([56b530e](https://github.com/marcusrbrown/systematic/commit/56b530ed9a22c4974c2d352cc4bce64546d2bfaa))
* **deps:** update Systematic to v3.35.0 ([#1437](https://github.com/marcusrbrown/systematic/issues/1437)) ([fb9e34d](https://github.com/marcusrbrown/systematic/commit/fb9e34d6be44748ea705f99ab25918dc8e8ebd3d))

### Miscellaneous Chores

* **dev:** update dependency playwright to v1.65.1 ([#1435](https://github.com/marcusrbrown/systematic/issues/1435)) ([646ae76](https://github.com/marcusrbrown/systematic/commit/646ae769ebd5b0b1715a8a13f18bf9d9c44ce7e7))

## [3.35.0](https://github.com/marcusrbrown/systematic/compare/v3.34.0...v3.35.0) (2026-11-17)

### Features

* use the metacogs counterfactual and synthesis skills at ce:plan and ce:review decision points ([#1430](https://github.com/marcusrbrown/systematic/issues/1430)) ([c997dff](https://github.com/marcusrbrown/systematic/commit/c997dff1a24e4d0cf26f6160a6b699b93354e6c5))

### Documentation

* **solutions:** record what reviewing unattended PRs, wiring companion skills and evaluating workflows taught ([#1432](https://github.com/marcusrbrown/systematic/issues/1432)) ([c5a2ba6](https://github.com/marcusrbrown/systematic/commit/c5a2ba68d6a4160a717127cd9f34cae7d68989f1))

### Tests

* **eval:** keep the user's Systematic config out of with/without eval arms ([#1433](https://github.com/marcusrbrown/systematic/issues/1433)) ([1b51c5e](https://github.com/marcusrbrown/systematic/commit/1b51c5e5ba1d15028a2634fb1d6bb4c5d2bec07c))

### Continuous Integration

* **deps:** update Systematic to v3.34.0 ([#1425](https://github.com/marcusrbrown/systematic/issues/1425)) ([2ed22fb](https://github.com/marcusrbrown/systematic/commit/2ed22fb554a8f59ee37f0de4950f07c4a429fad2))
* **release-notes:** give the narrating agent a scratch directory it can write under isolation ([#1426](https://github.com/marcusrbrown/systematic/issues/1426)) ([95fcd14](https://github.com/marcusrbrown/systematic/commit/95fcd14df2c9975aa1263fe49782a90e5480c1af))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.144.4 ([#1421](https://github.com/marcusrbrown/systematic/issues/1421)) ([6271c55](https://github.com/marcusrbrown/systematic/commit/6271c556adf16648a128df612bdc3368ad8d2bdb))
* **deps:** update fro-bot/agent to v0.144.5 ([#1434](https://github.com/marcusrbrown/systematic/issues/1434)) ([9da41df](https://github.com/marcusrbrown/systematic/commit/9da41dfc90d92cf9a44766559416bbaf223cd5bb))

## [3.34.0](https://github.com/marcusrbrown/systematic/compare/v3.33.2...v3.34.0) (2026-11-16)

### Features

* **ce-review:** pin the review scope once and have every reviewer read its own paths ([#1424](https://github.com/marcusrbrown/systematic/issues/1424)) ([530622b](https://github.com/marcusrbrown/systematic/commit/530622bcd90c7fd4614c135e63e772ae5931a262))
* **ce-review:** review unattended pull requests read-only, leave gates to CI, and re-ask instead of repairing ([#1422](https://github.com/marcusrbrown/systematic/issues/1422)) ([5e88e51](https://github.com/marcusrbrown/systematic/commit/5e88e51d8e6faa5c5461c819669fd6dbbe0c171d))

### Continuous Integration

* **deps:** update Systematic to v3.33.2 ([#1409](https://github.com/marcusrbrown/systematic/issues/1409)) ([f93529c](https://github.com/marcusrbrown/systematic/commit/f93529c5c8f87e649187716db952a1723ba585a8))
* **fro-bot:** let PR reviews use ce:review and leave the CI gates to CI ([#1417](https://github.com/marcusrbrown/systematic/issues/1417)) ([2c04a87](https://github.com/marcusrbrown/systematic/commit/2c04a8758c157736147d59d3599958689245ba88))
* run Fro Bot with isolate-agent ([#1420](https://github.com/marcusrbrown/systematic/issues/1420)) ([88b4119](https://github.com/marcusrbrown/systematic/commit/88b4119112a01874ce052c4dc5ac5757c53c5c2e))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.7 ([#1411](https://github.com/marcusrbrown/systematic/issues/1411)) ([ca74f66](https://github.com/marcusrbrown/systematic/commit/ca74f6651b4040881feeb9cba8aebaca865a2426))
* **deps:** update fro-bot/agent to v0.142.0 ([#1410](https://github.com/marcusrbrown/systematic/issues/1410)) ([069d444](https://github.com/marcusrbrown/systematic/commit/069d4440f87879a912c6b47ac8a88e547f3942ba))
* **deps:** update fro-bot/agent to v0.143.0 ([#1412](https://github.com/marcusrbrown/systematic/issues/1412)) ([0fde4a0](https://github.com/marcusrbrown/systematic/commit/0fde4a0296251cfe6ea59e26e5d6a57934278ce6))
* **deps:** update fro-bot/agent to v0.144.0 ([#1414](https://github.com/marcusrbrown/systematic/issues/1414)) ([ed37af2](https://github.com/marcusrbrown/systematic/commit/ed37af27e4997cd88cf3fbbebbd053cab2f23e73))
* **deps:** update fro-bot/agent to v0.144.1 ([#1415](https://github.com/marcusrbrown/systematic/issues/1415)) ([3bf4485](https://github.com/marcusrbrown/systematic/commit/3bf4485391c7522590f9b4302f7f38318845535d))
* **deps:** update fro-bot/agent to v0.144.2 ([#1418](https://github.com/marcusrbrown/systematic/issues/1418)) ([55e9794](https://github.com/marcusrbrown/systematic/commit/55e9794cafc0fd5b448729ff35cc0d8ee5b7c975))
* **dev:** update dependency typebox to v1.4.7 ([#1419](https://github.com/marcusrbrown/systematic/issues/1419)) ([6132c28](https://github.com/marcusrbrown/systematic/commit/6132c2850a4d0e46c95cd131cfe428f4e0820904))

## [3.33.2](https://github.com/marcusrbrown/systematic/compare/v3.33.1...v3.33.2) (2026-11-14)

### Bug Fixes

* accept newer host versions in ce:connect instead of refusing every version a release does not list ([#1407](https://github.com/marcusrbrown/systematic/issues/1407)) ([cda4628](https://github.com/marcusrbrown/systematic/commit/cda46284addd4837ed6c97f9bd395980c007f121))

### Continuous Integration

* **codeql:** skip the generated helper bundles, whose sources are scanned ([#1402](https://github.com/marcusrbrown/systematic/issues/1402)) ([b4010b3](https://github.com/marcusrbrown/systematic/commit/b4010b3b9edc0af0831c9a19b2a26e56e4891d88))
* **deps:** update Systematic to v3.33.1 ([#1404](https://github.com/marcusrbrown/systematic/issues/1404)) ([b7d5d80](https://github.com/marcusrbrown/systematic/commit/b7d5d80ec0eaded62d1d0d751a1dcfc3d45521fe))
* **fro-bot:** record the accepted dev-only High advisories so they stop escalating ([#1401](https://github.com/marcusrbrown/systematic/issues/1401)) ([85a9099](https://github.com/marcusrbrown/systematic/commit/85a9099eee117dbf4e2da44692b515d697e93656))

### Code Refactoring

* lift the single-ref allOf unwrap out of the schema generator's ref resolver ([#1403](https://github.com/marcusrbrown/systematic/issues/1403)) ([ded64c3](https://github.com/marcusrbrown/systematic/commit/ded64c30d9251ba8e7c41b56ad95311bf69ac163))

## [3.33.1](https://github.com/marcusrbrown/systematic/compare/v3.33.0...v3.33.1) (2026-11-14)

### Bug Fixes

* name the attempt a scheduled ce:connect candidate came from in its fetch line ([#1399](https://github.com/marcusrbrown/systematic/issues/1399)) ([e5d6f5d](https://github.com/marcusrbrown/systematic/commit/e5d6f5db1113acc413052e4b7c680f27d8bfd68b))

### Build System

* **deps:** update OpenCode v2 to v2.2.7 ([#1391](https://github.com/marcusrbrown/systematic/issues/1391)) ([bb1a567](https://github.com/marcusrbrown/systematic/commit/bb1a567e32146bb34c03bce4f4b85646a7ee5c46))
* **deps:** update Pi to v1.5.1 ([#1382](https://github.com/marcusrbrown/systematic/issues/1382)) ([e025bb2](https://github.com/marcusrbrown/systematic/commit/e025bb271c7d57aa55cc0bce3e81e0517441409a))
* **deps:** update Pi to v1.5.2 ([#1392](https://github.com/marcusrbrown/systematic/issues/1392)) ([61dee8e](https://github.com/marcusrbrown/systematic/commit/61dee8eecab7ff5e748c5127c5c4e95b60c0a75c))

### Documentation

* say the Claude Code bundle publishes on each release ([#1400](https://github.com/marcusrbrown/systematic/issues/1400)) ([79c996b](https://github.com/marcusrbrown/systematic/commit/79c996ba6c43ffc8ca68e2f65dc4d4484357df30))
* **solutions:** record what running ce:connect through the agent action on a schedule taught ([#1394](https://github.com/marcusrbrown/systematic/issues/1394)) ([8a1711d](https://github.com/marcusrbrown/systematic/commit/8a1711d3912aa5d6b5b1cb6d4877f130a36e8c7b))

### Tests

* wait for plugins to load before listing agents on OpenCode v2 ([#1395](https://github.com/marcusrbrown/systematic/issues/1395)) ([a1c2627](https://github.com/marcusrbrown/systematic/commit/a1c2627b6e065348ff3f47bf4902c76e3b97fa33))

### Continuous Integration

* **connect:** bound the agent step so a hung run still posts, and record the live runs ([#1393](https://github.com/marcusrbrown/systematic/issues/1393)) ([dde91df](https://github.com/marcusrbrown/systematic/commit/dde91dfa1a63a0e5cbf39c49756c104e2af1715b))
* **connect:** run a daily headless ce:connect slice and post a rotating report issue ([#1386](https://github.com/marcusrbrown/systematic/issues/1386)) ([950d2af](https://github.com/marcusrbrown/systematic/commit/950d2af1492be5273134f5adce1b72e432552853))
* **connect:** set up the scheduled agent step like the Fro Bot workflow ([#1390](https://github.com/marcusrbrown/systematic/issues/1390)) ([39e66b3](https://github.com/marcusrbrown/systematic/commit/39e66b30214722c739e6f6b0ec17beef107bdec8))
* **renovate:** bump the scheduled connect run's Systematic pin with each release ([#1397](https://github.com/marcusrbrown/systematic/issues/1397)) ([f42b18e](https://github.com/marcusrbrown/systematic/commit/f42b18e2b6891497fc9abb453f660f918eb303f0))
* run the Fro Bot and scheduled connect agent steps through one shared action ([#1396](https://github.com/marcusrbrown/systematic/issues/1396)) ([50ec3ea](https://github.com/marcusrbrown/systematic/commit/50ec3ea14159dbdf76f989c853aacba0516a0a1a))
* run the host contract only when a file it depends on changes ([#1398](https://github.com/marcusrbrown/systematic/issues/1398)) ([d3c5535](https://github.com/marcusrbrown/systematic/commit/d3c55351b7c0081d73477451a817f2e0d2163522))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.140.2 ([#1383](https://github.com/marcusrbrown/systematic/issues/1383)) ([f1c8c14](https://github.com/marcusrbrown/systematic/commit/f1c8c146d69269400d515443cb0cc00c85678a15))
* **deps:** update fro-bot/agent to v0.140.3 ([#1388](https://github.com/marcusrbrown/systematic/issues/1388)) ([fab6f00](https://github.com/marcusrbrown/systematic/commit/fab6f00d16776b02b46cdf253f91abba280c8608))

## [3.33.0](https://github.com/marcusrbrown/systematic/compare/v3.32.3...v3.33.0) (2026-11-12)

### Features

* run ce:connect over a saved group or picked projects, and import a CI run's candidates ([#1380](https://github.com/marcusrbrown/systematic/issues/1380)) ([492903d](https://github.com/marcusrbrown/systematic/commit/492903db0f3d58054161c713d89dd47bb5ceb22f))

### Documentation

* describe the v2 installer order, the fail-closed tool guard and the host-support table accurately ([#1377](https://github.com/marcusrbrown/systematic/issues/1377)) ([d0fa693](https://github.com/marcusrbrown/systematic/commit/d0fa6930dceb63142334434e21838be3cc4f3b6e))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.6 ([#1355](https://github.com/marcusrbrown/systematic/issues/1355)) ([2fcde4c](https://github.com/marcusrbrown/systematic/commit/2fcde4cc43c0e136636b2343546d392c1f401d5f))
* **deps:** update fro-bot/agent to v0.140.1 ([#1379](https://github.com/marcusrbrown/systematic/issues/1379)) ([581ba2d](https://github.com/marcusrbrown/systematic/commit/581ba2df43fdc66adef60220f843631551626ef7))
* **dev:** update dependency typebox to v1.4.5 ([#1353](https://github.com/marcusrbrown/systematic/issues/1353)) ([f80b06e](https://github.com/marcusrbrown/systematic/commit/f80b06ef5b413ef6183eaa379fe608099dd234b1))

## [3.32.3](https://github.com/marcusrbrown/systematic/compare/v3.32.2...v3.32.3) (2026-11-12)

### Bug Fixes

* keep the connections researcher read-only on OpenCode v2 when another definition of it exists ([#1375](https://github.com/marcusrbrown/systematic/issues/1375)) ([b2a1580](https://github.com/marcusrbrown/systematic/commit/b2a1580f36e67b6dadec76a4b9dc911462dd627e))
* keep the connections researcher read-only when another config entry defines the same agent ([#1370](https://github.com/marcusrbrown/systematic/issues/1370)) ([3ec583b](https://github.com/marcusrbrown/systematic/commit/3ec583b2a1c215e75d38553e394b352d626ba4be))

### Build System

* **deps:** update OpenCode v2 to v2.2.6 ([#1359](https://github.com/marcusrbrown/systematic/issues/1359)) ([92f0aeb](https://github.com/marcusrbrown/systematic/commit/92f0aeb866f9ccce9d621b50579584fbb0eb5cd1))

### Documentation

* **solutions:** record that a restated pin version follows the pin through Renovate ([#1376](https://github.com/marcusrbrown/systematic/issues/1376)) ([88de8eb](https://github.com/marcusrbrown/systematic/commit/88de8eb9842d81b56366ead9e219d37879f9a10a))

### Tests

* stop tying the host-support table to the host version pins ([#1369](https://github.com/marcusrbrown/systematic/issues/1369)) ([d0d42b6](https://github.com/marcusrbrown/systematic/commit/d0d42b61bd7ba3223ca437a0515838c2da6a001f))

### Continuous Integration

* **renovate:** bump the ce:connect host-support rows with their host pins ([#1371](https://github.com/marcusrbrown/systematic/issues/1371)) ([c2be200](https://github.com/marcusrbrown/systematic/commit/c2be2009c83325283ffbf89b5a9429f14465577c))

### Miscellaneous Chores

* apply three local fixes from the cross-project learnings sweep ([#1373](https://github.com/marcusrbrown/systematic/issues/1373)) ([933267d](https://github.com/marcusrbrown/systematic/commit/933267d7029215f2939789221421075e8dbf69b0))
* **deps:** update fro-bot/agent to v0.138.0 ([#1363](https://github.com/marcusrbrown/systematic/issues/1363)) ([b8009b4](https://github.com/marcusrbrown/systematic/commit/b8009b4c471cd1cee6be39ff4574e16f24a78eea))

## [3.32.2](https://github.com/marcusrbrown/systematic/compare/v3.32.1...v3.32.2) (2026-11-11)

### Bug Fixes

* keep the connections researcher searching when results are truncated ([#1358](https://github.com/marcusrbrown/systematic/issues/1358)) ([178c32b](https://github.com/marcusrbrown/systematic/commit/178c32b00f6ae084beaa0c04f75b4ca0b0c0f9b1))
* keep the connections researcher's free text within the helper's caps ([#1367](https://github.com/marcusrbrown/systematic/issues/1367)) ([67a6006](https://github.com/marcusrbrown/systematic/commit/67a6006bafb303254c8eaaf0dce0a033183362ff))
* name each dropped candidate in the ce:connect digest and run record ([#1364](https://github.com/marcusrbrown/systematic/issues/1364)) ([ba42442](https://github.com/marcusrbrown/systematic/commit/ba424429b89e78d8a20c1754572a423aa7e63f4e))
* require OpenCode v2 2.2.5, the version CI verifies ([#1356](https://github.com/marcusrbrown/systematic/issues/1356)) ([3941246](https://github.com/marcusrbrown/systematic/commit/39412460bdb9140b1687f8631718491e602ab154))
* **security:** restore patched Undici for node-gyp ([#1360](https://github.com/marcusrbrown/systematic/issues/1360)) ([37f56ca](https://github.com/marcusrbrown/systematic/commit/37f56cae0ab76f17795d52c0d92d54d2550c39d9))
* type against the Node major CI runs and pin the OpenCode source clone to the build base ([#1349](https://github.com/marcusrbrown/systematic/issues/1349)) ([6954172](https://github.com/marcusrbrown/systematic/commit/695417269fca289b20304bfd916436a15a9d12d1))

### Tests

* give the executed release-notes step cases a 30 s timeout ([#1354](https://github.com/marcusrbrown/systematic/issues/1354)) ([28078aa](https://github.com/marcusrbrown/systematic/commit/28078aa21e61bfa1f5ef0aa0c99bc563b486c619))
* **packaging:** reject missing ce-connect skill fixtures ([#1365](https://github.com/marcusrbrown/systematic/issues/1365)) ([0d96619](https://github.com/marcusrbrown/systematic/commit/0d966198748fdc8dc79069b141696a18bae17626))
* wait for a working OpenCode server and reap timed-out availability probes ([#1351](https://github.com/marcusrbrown/systematic/issues/1351)) ([cf91478](https://github.com/marcusrbrown/systematic/commit/cf9147832a8e5023f0475bcef59bebb67a3943c8))

### Continuous Integration

* **docs:** scope the docs deploy App token to the gh-pages push ([#1362](https://github.com/marcusrbrown/systematic/issues/1362)) ([5ed301e](https://github.com/marcusrbrown/systematic/commit/5ed301e5e0544fa8c4b03aab208b262d79e93514))
* **release-notes:** drop the off-target log grep and correct how runs are identified ([#1352](https://github.com/marcusrbrown/systematic/issues/1352)) ([09c2c9b](https://github.com/marcusrbrown/systematic/commit/09c2c9b0960def0debed5a33a971b78b6c3d771c))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.137.0 ([#1357](https://github.com/marcusrbrown/systematic/issues/1357)) ([039d984](https://github.com/marcusrbrown/systematic/commit/039d984ff32a8b144918096c301ce45a9fd1ac1c))
* **dev:** update dependency playwright to v1.65.0 ([#1338](https://github.com/marcusrbrown/systematic/issues/1338)) ([3127c9e](https://github.com/marcusrbrown/systematic/commit/3127c9ed0b4ace97e6a56063555559ad51769dff))

## [3.32.1](https://github.com/marcusrbrown/systematic/compare/v3.32.0...v3.32.1) (2026-11-09)

### Bug Fixes

* fail the approval backstop on a failed dismissal and check promotion copies against the whole source ([#1344](https://github.com/marcusrbrown/systematic/issues/1344)) ([6f42d56](https://github.com/marcusrbrown/systematic/commit/6f42d56482d6998164f906ac039691c0edfb7ec4))
* **security:** patch vulnerable Undici tooling consumers ([#1346](https://github.com/marcusrbrown/systematic/issues/1346)) ([6abf822](https://github.com/marcusrbrown/systematic/commit/6abf8229bc1f09de9978b115fa807f3bf78636fd))

### Documentation

* **solutions:** record the lessons from building and shipping ce:connect ([#1343](https://github.com/marcusrbrown/systematic/issues/1343)) ([2aa1e56](https://github.com/marcusrbrown/systematic/commit/2aa1e56f031277cc4e9467ff66a161387b521d6b))

### Continuous Integration

* narrow release credentials and isolate the Fro Bot approval backstop ([#1342](https://github.com/marcusrbrown/systematic/issues/1342)) ([3429e81](https://github.com/marcusrbrown/systematic/commit/3429e81e2ec8f5713d5b940b1f0223db9ba2faba))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.136.3 ([#1335](https://github.com/marcusrbrown/systematic/issues/1335)) ([1d163c4](https://github.com/marcusrbrown/systematic/commit/1d163c45a3405fa08faafae72af698a052bdad13))
* **release:** v3.32.1 ([ff6b92e](https://github.com/marcusrbrown/systematic/commit/ff6b92efc08cd0124f596358795a1af6b99ad37e))

## [3.32.0](https://github.com/marcusrbrown/systematic/compare/v3.31.6...v3.32.0) (2026-11-08)

### Features

* find cross-project connections between learnings with ce:connect ([#1336](https://github.com/marcusrbrown/systematic/issues/1336)) ([28e72b0](https://github.com/marcusrbrown/systematic/commit/28e72b02f0b99cd68a338e45c0556d5e9f633ff9))

## [3.31.6](https://github.com/marcusrbrown/systematic/compare/v3.31.5...v3.31.6) (2026-11-08)

### Bug Fixes

* **security:** patch tar member-selection recursion in tooling ([#1333](https://github.com/marcusrbrown/systematic/issues/1333)) ([3a8bc4a](https://github.com/marcusrbrown/systematic/commit/3a8bc4a1525879751401fb05b21054af4b15f89d))
* **security:** reject ambiguous IPv4 literals in tooling ([#1326](https://github.com/marcusrbrown/systematic/issues/1326)) ([86d204b](https://github.com/marcusrbrown/systematic/commit/86d204b008777d560141d0e2446fa6a61527fd29))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.5 ([#1331](https://github.com/marcusrbrown/systematic/issues/1331)) ([7854c5f](https://github.com/marcusrbrown/systematic/commit/7854c5f602802a0886b8ac08915a9895225264fb))
* **deps:** update fro-bot/agent to v0.136.0 ([#1323](https://github.com/marcusrbrown/systematic/issues/1323)) ([57ebe34](https://github.com/marcusrbrown/systematic/commit/57ebe348e9a0e3872505eb90e67c1f4f516604f6))
* **deps:** update fro-bot/agent to v0.136.1 ([#1330](https://github.com/marcusrbrown/systematic/issues/1330)) ([17bb5b6](https://github.com/marcusrbrown/systematic/commit/17bb5b63f9c3c04355d06f9faab5e8553c4ff4ac))
* **deps:** update fro-bot/agent to v0.136.2 ([#1332](https://github.com/marcusrbrown/systematic/issues/1332)) ([185d3f9](https://github.com/marcusrbrown/systematic/commit/185d3f966810385b694a50bba3e6f0687fc3ecbf))
* **dev:** update dependency rimraf to v6.1.4 ([#1325](https://github.com/marcusrbrown/systematic/issues/1325)) ([150200d](https://github.com/marcusrbrown/systematic/commit/150200d0f6d71fbf0523d55a5dfcd8988a6b5f2a))
* stop loading the plugin from source in this repository ([#1324](https://github.com/marcusrbrown/systematic/issues/1324)) ([020ed87](https://github.com/marcusrbrown/systematic/commit/020ed87b005385c78123acd85d089ede8c016157))

## [3.31.5](https://github.com/marcusrbrown/systematic/compare/v3.31.4...v3.31.5) (2026-11-06)

### Bug Fixes

* keep config show from printing a project file outside the repository ([#1321](https://github.com/marcusrbrown/systematic/issues/1321)) ([1d7aac7](https://github.com/marcusrbrown/systematic/commit/1d7aac70a3af111b530a0ca8fd6a223b6c54134e)), closes [#1314](https://github.com/marcusrbrown/systematic/issues/1314)

## [3.31.4](https://github.com/marcusrbrown/systematic/compare/v3.31.3...v3.31.4) (2026-11-06)

### Bug Fixes

* keep a broken project config from stopping the plugin ([#1319](https://github.com/marcusrbrown/systematic/issues/1319)) ([446f7cf](https://github.com/marcusrbrown/systematic/commit/446f7cf3a2373b9a28414ee7b1d47b09250ccdcd))

### Documentation

* describe the five config layers and the filled v2 installers ([#1311](https://github.com/marcusrbrown/systematic/issues/1311)) ([2aaa973](https://github.com/marcusrbrown/systematic/commit/2aaa973c9e37cc908286589267b848f37dd310a9))
* **solutions:** mark the removed converter as history in import learnings ([#1308](https://github.com/marcusrbrown/systematic/issues/1308)) ([34b6a2a](https://github.com/marcusrbrown/systematic/commit/34b6a2a4ba4654508d42783fc11bbe6771e19f3d))

### Continuous Integration

* **fro-bot:** rotate a daily report issue and harden the scheduled run ([#1309](https://github.com/marcusrbrown/systematic/issues/1309)) ([a52278f](https://github.com/marcusrbrown/systematic/commit/a52278fcaf5d3a046d40dd27480d0a46410df2c7))
* **fro-bot:** stop reporting expected secret-scanning and docs-stub gaps ([#1312](https://github.com/marcusrbrown/systematic/issues/1312)) ([f47e2dd](https://github.com/marcusrbrown/systematic/commit/f47e2dd6fb1398a9052ca8c4a52b0133484e15a8))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.135.1 ([#1315](https://github.com/marcusrbrown/systematic/issues/1315)) ([7a8b234](https://github.com/marcusrbrown/systematic/commit/7a8b23488b927247aad1592acd64b6e85ba91611))
* fix the ensure-ignore test timeout and solutions markdownlint errors ([#1316](https://github.com/marcusrbrown/systematic/issues/1316)) ([0e9a98f](https://github.com/marcusrbrown/systematic/commit/0e9a98f7ba78cb2b403af2c7f2c2e8b63f86d250))
* **scripts:** anchor the frontmatter extractor and gate ideation doc parsing ([#1317](https://github.com/marcusrbrown/systematic/issues/1317)) ([53a3d3f](https://github.com/marcusrbrown/systematic/commit/53a3d3f0d3e52fe50249efe149d563799ad7ad5f))

## [3.31.3](https://github.com/marcusrbrown/systematic/compare/v3.31.2...v3.31.3) (2026-11-05)

### Bug Fixes

* credit compound-engineering in the bundled attributions ([#1306](https://github.com/marcusrbrown/systematic/issues/1306)) ([800c99b](https://github.com/marcusrbrown/systematic/commit/800c99b7f7512c2d2f3f8a3f3170d9c74231aa6d))

### Documentation

* **contributing:** add a project skill for importing upstream content ([#1305](https://github.com/marcusrbrown/systematic/issues/1305)) ([5016e51](https://github.com/marcusrbrown/systematic/commit/5016e51d7738da61dec4f02a4717857f86c26ed5))

## [3.31.2](https://github.com/marcusrbrown/systematic/compare/v3.31.1...v3.31.2) (2026-11-05)

### Bug Fixes

* let ce:review save its artifacts in a non-git directory on its own filesystem ([#1303](https://github.com/marcusrbrown/systematic/issues/1303)) ([d6e84ab](https://github.com/marcusrbrown/systematic/commit/d6e84ab321ca9cb6ad82f69609e4d74bac674e2c))

### Build System

* **deps:** update Pi to v1.5.0 ([#1301](https://github.com/marcusrbrown/systematic/issues/1301)) ([32144ed](https://github.com/marcusrbrown/systematic/commit/32144ed9601a93787cfebb370f8fb43f088cab59))

### Documentation

* **solutions:** record the shared-file dedupe and warning attribution lessons from config locations ([#1302](https://github.com/marcusrbrown/systematic/issues/1302)) ([db04a6c](https://github.com/marcusrbrown/systematic/commit/db04a6c2801b221d92f4fd4c9692b248653c80cd))

### Miscellaneous Chores

* **deps:** update github/codeql-action action to v4.39.3 ([#1297](https://github.com/marcusrbrown/systematic/issues/1297)) ([8d28f89](https://github.com/marcusrbrown/systematic/commit/8d28f8952fd773b0ddf7c5338d5f33b4731dc7a0))

## [3.31.1](https://github.com/marcusrbrown/systematic/compare/v3.31.0...v3.31.1) (2026-11-05)

### Bug Fixes

* keep config warnings private to allowed projects and bound every config read ([#1299](https://github.com/marcusrbrown/systematic/issues/1299)) ([ef517dd](https://github.com/marcusrbrown/systematic/commit/ef517dd5ead52490b0dcdd318f50f6691ae02140))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.135.0 ([#1298](https://github.com/marcusrbrown/systematic/issues/1298)) ([798c61b](https://github.com/marcusrbrown/systematic/commit/798c61ba7fe56164a398818b6aa28eee807bd82e))

## [3.31.0](https://github.com/marcusrbrown/systematic/compare/v3.30.1...v3.31.0) (2026-11-04)

### Features

* read project config from the repo root, add a local user overlay and search source excludes ([#1295](https://github.com/marcusrbrown/systematic/issues/1295)) ([e078196](https://github.com/marcusrbrown/systematic/commit/e07819657f1bd678ab033ad73a1f16c21f5025bb))

## [3.30.1](https://github.com/marcusrbrown/systematic/compare/v3.30.0...v3.30.1) (2026-11-03)

### Bug Fixes

* route the OMO profile to current models and check shipped model IDs ([#1292](https://github.com/marcusrbrown/systematic/issues/1292)) ([7325f46](https://github.com/marcusrbrown/systematic/commit/7325f46739fea6546be31b996339e3b6f995fd20))

### Documentation

* **solutions:** record the unlistable-root and traversal-budget lessons from external search ([#1291](https://github.com/marcusrbrown/systematic/issues/1291)) ([f3167df](https://github.com/marcusrbrown/systematic/commit/f3167df0d341591953f05d189be963ed7d019efa))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.134.0 ([#1293](https://github.com/marcusrbrown/systematic/issues/1293)) ([e7988f1](https://github.com/marcusrbrown/systematic/commit/e7988f1c34d36750553329cb35516acb16216902))
* **dev:** update dependency @types/node to v26.6.6 ([#1271](https://github.com/marcusrbrown/systematic/issues/1271)) ([0b7d032](https://github.com/marcusrbrown/systematic/commit/0b7d032fa9227733bfa130715748132c5ef2fdcc))

## [3.30.0](https://github.com/marcusrbrown/systematic/compare/v3.29.1...v3.30.0) (2026-11-03)

### Features

* search opt-in external decision sources ([#1289](https://github.com/marcusrbrown/systematic/issues/1289)) ([b07272b](https://github.com/marcusrbrown/systematic/commit/b07272b0e1b7230fb344d86a26909eda812c4dd1))

### Build System

* **deps:** update OpenCode v2 to v2.2.5 ([#1288](https://github.com/marcusrbrown/systematic/issues/1288)) ([8fbd4d7](https://github.com/marcusrbrown/systematic/commit/8fbd4d7c882f90c3ea6f0621a4183e182fe94883))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.133.1 ([#1287](https://github.com/marcusrbrown/systematic/issues/1287)) ([544d4b0](https://github.com/marcusrbrown/systematic/commit/544d4b0aea8f675c184d8637284efc9bf2a43edf))
* **dev:** update dependency @tintinweb/pi-subagents to v0.22.1 ([#1286](https://github.com/marcusrbrown/systematic/issues/1286)) ([b844095](https://github.com/marcusrbrown/systematic/commit/b84409583eea71d2dba80ada0331caa4f05f296e))

## [3.29.1](https://github.com/marcusrbrown/systematic/compare/v3.29.0...v3.29.1) (2026-11-02)

### Build System

* **deps:** update OpenCode v2 to v2.2.1 ([#1276](https://github.com/marcusrbrown/systematic/issues/1276)) ([1e90315](https://github.com/marcusrbrown/systematic/commit/1e90315b9bad05831f6e3c30b3c184daaee71809))
* **deps:** update OpenCode v2 to v2.2.3 ([#1280](https://github.com/marcusrbrown/systematic/issues/1280)) ([6a772ec](https://github.com/marcusrbrown/systematic/commit/6a772ec5729a2da0f939246b45007be9ca1bc1b2))

### Documentation

* **skills:** document the ce:review finalize metadata shape ([#1283](https://github.com/marcusrbrown/systematic/issues/1283)) ([3d08571](https://github.com/marcusrbrown/systematic/commit/3d085716bde58221c6037a3011907da5f2a3ac4a))
* **skills:** document the ce:review merge decision shape ([#1285](https://github.com/marcusrbrown/systematic/issues/1285)) ([eb5e6a3](https://github.com/marcusrbrown/systematic/commit/eb5e6a37e6dd81918ac99110e8206ec7abfb47f8))
* **solutions:** correct when a single-document kind is returned by search ([#1274](https://github.com/marcusrbrown/systematic/issues/1274)) ([32e2097](https://github.com/marcusrbrown/systematic/commit/32e2097f112d11c26bc507344900f8707ee2ec87))
* **solutions:** record the past-work search lessons ([#1273](https://github.com/marcusrbrown/systematic/issues/1273)) ([ebae8a4](https://github.com/marcusrbrown/systematic/commit/ebae8a4a491e59148a53ac0c10650df4f95f0eae))
* **solutions:** record why mined needs could not settle external decision stores ([#1281](https://github.com/marcusrbrown/systematic/issues/1281)) ([9e4a417](https://github.com/marcusrbrown/systematic/commit/9e4a417e3afe8ecc2f349a184add7642159dc8ab))
* **solutions:** record why search stays lexical-only for now ([#1278](https://github.com/marcusrbrown/systematic/issues/1278)) ([94ecfb0](https://github.com/marcusrbrown/systematic/commit/94ecfb0eb3c6f888e6e3deaea44c7a3779ae8892))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.4 ([#1275](https://github.com/marcusrbrown/systematic/issues/1275)) ([bd1d4a8](https://github.com/marcusrbrown/systematic/commit/bd1d4a868f34a683d77b6627645b65e0899742a1))
* **deps:** update fro-bot/agent to v0.131.0 ([#1270](https://github.com/marcusrbrown/systematic/issues/1270)) ([4c0265c](https://github.com/marcusrbrown/systematic/commit/4c0265c3fb5cea40487a3ee44b8054db67a3780a))
* **deps:** update fro-bot/agent to v0.132.0 ([#1277](https://github.com/marcusrbrown/systematic/issues/1277)) ([0a5fa53](https://github.com/marcusrbrown/systematic/commit/0a5fa53003a77e3d1c2d666e22216583ef917fbd))

## [3.29.0](https://github.com/marcusrbrown/systematic/compare/v3.28.1...v3.29.0) (2026-10-31)

### Features

* search past plans, brainstorms and ideation ([#1269](https://github.com/marcusrbrown/systematic/issues/1269)) ([da65914](https://github.com/marcusrbrown/systematic/commit/da6591409a4dc8854c08a7d60d370699fe405aaf))

## [3.28.1](https://github.com/marcusrbrown/systematic/compare/v3.28.0...v3.28.1) (2026-10-31)

### Bug Fixes

* accept qualified agent names in Pi delegation ([#1267](https://github.com/marcusrbrown/systematic/issues/1267)) ([cd990ec](https://github.com/marcusrbrown/systematic/commit/cd990ec5e7adef7b684e99952ae3983f4513bdad))

### Build System

* **dev:** update OpenCode to v1.19.5 ([#1266](https://github.com/marcusrbrown/systematic/issues/1266)) ([6126549](https://github.com/marcusrbrown/systematic/commit/61265494f1a1a4fee7572d085a6188fd0261c74a))

### Documentation

* **solutions:** record why fused search lost to lexical and the frontmatter delimiter fix ([#1263](https://github.com/marcusrbrown/systematic/issues/1263)) ([f32f378](https://github.com/marcusrbrown/systematic/commit/f32f378dd081f9d163fcd82d31c07b0a0218464f))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.130.1 ([#1264](https://github.com/marcusrbrown/systematic/issues/1264)) ([a3fa17f](https://github.com/marcusrbrown/systematic/commit/a3fa17f471066d7f8fb3b99eeb393ad4ede07ddb))
* **deps:** update fro-bot/agent to v0.130.2 ([#1265](https://github.com/marcusrbrown/systematic/issues/1265)) ([2ceefc6](https://github.com/marcusrbrown/systematic/commit/2ceefc6c650acbea0ac4292ae253c93fd04242ef))

## [3.28.0](https://github.com/marcusrbrown/systematic/compare/v3.27.2...v3.28.0) (2026-10-31)

### Features

* search past solutions from every harness ([#1261](https://github.com/marcusrbrown/systematic/issues/1261)) ([42c3618](https://github.com/marcusrbrown/systematic/commit/42c3618de13d7e37e9c29b1d998fd2c00e1077c5))

### Documentation

* **solutions:** validate frontmatter from other harnesses before passing it to OpenCode ([#1257](https://github.com/marcusrbrown/systematic/issues/1257)) ([f16af3f](https://github.com/marcusrbrown/systematic/commit/f16af3ff17e5ac962e69a9242c8870c3bd79bb94))

### Code Refactoring

* move the discovered-skill collector's docblock onto its function ([#1258](https://github.com/marcusrbrown/systematic/issues/1258)) ([321e9d4](https://github.com/marcusrbrown/systematic/commit/321e9d4196fbfa5c5ff4e36abeebc14c414fec6e))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.130.0 ([#1260](https://github.com/marcusrbrown/systematic/issues/1260)) ([a57551b](https://github.com/marcusrbrown/systematic/commit/a57551be414d73a5edd68c6fa956e7f04adae8b1))
* **dev:** update dependency agent-browser to v0.39.4 ([#1259](https://github.com/marcusrbrown/systematic/issues/1259)) ([d3e2a35](https://github.com/marcusrbrown/systematic/commit/d3e2a3524c40cb7749532406f4a5fd298bcb26d2))

## [3.27.2](https://github.com/marcusrbrown/systematic/compare/v3.27.1...v3.27.2) (2026-10-29)

### Bug Fixes

* pass valid routing fields from discovered skills to OpenCode v1 commands ([#1254](https://github.com/marcusrbrown/systematic/issues/1254)) ([af08f14](https://github.com/marcusrbrown/systematic/commit/af08f1499ac865867ca8d5adc4079c78c37e57a8))

### Documentation

* add a security policy ([#1250](https://github.com/marcusrbrown/systematic/issues/1250)) ([b8d6c51](https://github.com/marcusrbrown/systematic/commit/b8d6c513dcb8756de0624111aa90045666fe7677))
* **solutions:** record the OCX registry type gap and v1 skill permission names ([#1249](https://github.com/marcusrbrown/systematic/issues/1249)) ([d5e6c64](https://github.com/marcusrbrown/systematic/commit/d5e6c646f48803776a4deb418dc21d981fbd1e40))

### Continuous Integration

* keep only the preview plugins in .releaserc.yaml ([#1252](https://github.com/marcusrbrown/systematic/issues/1252)) ([2bb51b8](https://github.com/marcusrbrown/systematic/commit/2bb51b80c9e7eb061835eca4d6901482bee3a8de))
* protect v* release tags with rulesets ([#1251](https://github.com/marcusrbrown/systematic/issues/1251)) ([7d92f0d](https://github.com/marcusrbrown/systematic/commit/7d92f0ddcc1cc8c93b7a78cd5124e605e46e6f20))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.129.0 ([#1248](https://github.com/marcusrbrown/systematic/issues/1248)) ([8358a16](https://github.com/marcusrbrown/systematic/commit/8358a1633bda0fc50fddfa726706bacb5e14d8c5))
* **dev:** update dependency agent-browser to v0.39.3 ([#1255](https://github.com/marcusrbrown/systematic/issues/1255)) ([639eaec](https://github.com/marcusrbrown/systematic/commit/639eaecd94f743568f4fe97d4bf0ff8d8fe89249))

## [3.27.1](https://github.com/marcusrbrown/systematic/compare/v3.27.0...v3.27.1) (2026-10-29)

### Bug Fixes

* let managed skill lists and disabled skills apply to both skill tools on OpenCode v1 ([#1246](https://github.com/marcusrbrown/systematic/issues/1246)) ([ef2acec](https://github.com/marcusrbrown/systematic/commit/ef2acec36cf6aa658d1f15753dbb28a75a0621fc))
* make the OCX plugin component install on OCX 2.x ([#1245](https://github.com/marcusrbrown/systematic/issues/1245)) ([ccd87c7](https://github.com/marcusrbrown/systematic/commit/ccd87c768781771201ff21e57028b8346c74d30d))

### Documentation

* **solutions:** record OpenCode v2 port lessons and refresh v1-only docs ([#1244](https://github.com/marcusrbrown/systematic/issues/1244)) ([aedf744](https://github.com/marcusrbrown/systematic/commit/aedf744adaffd3e83344d2e8a69a5f733318b2cb))

## [3.27.0](https://github.com/marcusrbrown/systematic/compare/v3.26.4...v3.27.0) (2026-10-28)

### Features

* support OpenCode v2 alongside OpenCode v1 ([#1239](https://github.com/marcusrbrown/systematic/issues/1239)) ([73fdd01](https://github.com/marcusrbrown/systematic/commit/73fdd019431a7a0e4e869da6522b5b5b69656f44))

### Tests

* clean up temp directories that unit tests create ([#1236](https://github.com/marcusrbrown/systematic/issues/1236)) ([21b5f29](https://github.com/marcusrbrown/systematic/commit/21b5f295784ee308ef54f77666a39dab1fed458f))

### Continuous Integration

* check every generated surface with one list and one drift command ([#1233](https://github.com/marcusrbrown/systematic/issues/1233)) ([4ec4c4c](https://github.com/marcusrbrown/systematic/commit/4ec4c4cbc3dfb60849f41c5cc7d90bc4d911676a))
* remove omo-providers from fro-bot.yaml ([#1238](https://github.com/marcusrbrown/systematic/issues/1238)) ([73ebc5a](https://github.com/marcusrbrown/systematic/commit/73ebc5ac937163a789daac177ab5d9734364fdfa))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.3 ([#1235](https://github.com/marcusrbrown/systematic/issues/1235)) ([22444fc](https://github.com/marcusrbrown/systematic/commit/22444fc608eca982fcdb486d5c8c6cdb9f539307))
* **deps:** update fro-bot/agent to v0.126.0 ([#1234](https://github.com/marcusrbrown/systematic/issues/1234)) ([da61c20](https://github.com/marcusrbrown/systematic/commit/da61c20b2fe3123c7d70e986202cdb995f83ec4c))
* **deps:** update fro-bot/agent to v0.127.0 ([#1237](https://github.com/marcusrbrown/systematic/issues/1237)) ([bc2f272](https://github.com/marcusrbrown/systematic/commit/bc2f272063386eeecbecea1b715200e147671336))

## [3.26.4](https://github.com/marcusrbrown/systematic/compare/v3.26.3...v3.26.4) (2026-10-26)

### Bug Fixes

* **skills:** align compound refresh deletes, overlap output and doc naming ([#1231](https://github.com/marcusrbrown/systematic/issues/1231)) ([db26033](https://github.com/marcusrbrown/systematic/commit/db26033d4f1e47c4b7ddd4e1988abf6a102e500e))

## [3.26.3](https://github.com/marcusrbrown/systematic/compare/v3.26.2...v3.26.3) (2026-10-26)

### Bug Fixes

* **skills:** make the solution-doc contract stack-neutral and consistent ([#1228](https://github.com/marcusrbrown/systematic/issues/1228)) ([aca6b9a](https://github.com/marcusrbrown/systematic/commit/aca6b9a632136aeb0a06a297d3e539036ebbb72c))

### Documentation

* **contributing:** add test isolation, verification and release-title rules to AGENTS.md ([#1224](https://github.com/marcusrbrown/systematic/issues/1224)) ([1ab2fe8](https://github.com/marcusrbrown/systematic/commit/1ab2fe8ef211f8e586035bee3f5d6bf888f727fa))
* **plans:** reconcile plan statuses with shipped work and record the 2026-10-25 ideation ([#1225](https://github.com/marcusrbrown/systematic/issues/1225)) ([de3ab1b](https://github.com/marcusrbrown/systematic/commit/de3ab1bdaab9e02465d09b0019ef8835588938f9))
* **solutions:** record restating CI-only lifecycle rules in agent prose and reporting circular YAML values ([#1230](https://github.com/marcusrbrown/systematic/issues/1230)) ([e2e7644](https://github.com/marcusrbrown/systematic/commit/e2e764471680a06138097533e7be42032df79f94))
* **solutions:** record sizing a skill refresh to the ask and inferring the main worktree root ([#1222](https://github.com/marcusrbrown/systematic/issues/1222)) ([671d8b5](https://github.com/marcusrbrown/systematic/commit/671d8b563fd8b232b0521e0403582c3e56f64f44))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.125.4 ([#1226](https://github.com/marcusrbrown/systematic/issues/1226)) ([1fade54](https://github.com/marcusrbrown/systematic/commit/1fade5451b26373dcc9d99fff35a86fd89579fb9))
* **deps:** update fro-bot/agent to v0.125.5 ([#1227](https://github.com/marcusrbrown/systematic/issues/1227)) ([4b395a5](https://github.com/marcusrbrown/systematic/commit/4b395a5bc97bb1ad876673297754334f2a5b3e2a))
* **dev:** update dependency agent-browser to v0.39.2 ([#1223](https://github.com/marcusrbrown/systematic/issues/1223)) ([0cbde86](https://github.com/marcusrbrown/systematic/commit/0cbde86f1ffbee9afa8c350932aaa6a1c7c7e106))

## [3.26.2](https://github.com/marcusrbrown/systematic/compare/v3.26.1...v3.26.2) (2026-10-25)

### Bug Fixes

* **skills:** refresh git-worktree and place worktrees under .worktrees ([#1220](https://github.com/marcusrbrown/systematic/issues/1220)) ([86b667d](https://github.com/marcusrbrown/systematic/commit/86b667d463332747a2df9ef1c00f31daac1ca611))

### Build System

* **dev:** update OpenCode to v1.19.4 ([#1219](https://github.com/marcusrbrown/systematic/issues/1219)) ([53aede5](https://github.com/marcusrbrown/systematic/commit/53aede5333aa1e19ecb2c17f1785282fdbbb4956))

### Miscellaneous Chores

* **dev:** update dependency typebox to v1.4.3 ([#1218](https://github.com/marcusrbrown/systematic/issues/1218)) ([6674504](https://github.com/marcusrbrown/systematic/commit/6674504071c69116e0540bad67cfeba21d51f317))

## [3.26.1](https://github.com/marcusrbrown/systematic/compare/v3.26.0...v3.26.1) (2026-10-25)

### Bug Fixes

* **security:** patch compatible Undici consumers ([#1215](https://github.com/marcusrbrown/systematic/issues/1215)) ([3de13d4](https://github.com/marcusrbrown/systematic/commit/3de13d481b792ea0901f88fa57c5b7a0a235fdbd))
* **skills:** pass git-commit-push-pr PR bodies with --body-file ([#1213](https://github.com/marcusrbrown/systematic/issues/1213)) ([c62268a](https://github.com/marcusrbrown/systematic/commit/c62268ab84009d0e88c1e82005aa795b633318f3))

### Build System

* **deps:** update Pi to v1.4.0 ([#1217](https://github.com/marcusrbrown/systematic/issues/1217)) ([518cec3](https://github.com/marcusrbrown/systematic/commit/518cec36b813dc49e454cdaeef49a7bf35d51434))

### Documentation

* **solutions:** record how to publish PR evidence images and edit a managed Markdown section safely ([#1212](https://github.com/marcusrbrown/systematic/issues/1212)) ([75ea6ea](https://github.com/marcusrbrown/systematic/commit/75ea6ea39e25d3c634f9e89d3f0f2c5c5120b558))

### Miscellaneous Chores

* **deps:** update dependency @biomejs/biome to v2.6.2 ([#1216](https://github.com/marcusrbrown/systematic/issues/1216)) ([e4c101e](https://github.com/marcusrbrown/systematic/commit/e4c101e45f62eac3faf55dc7a9bc6ed867a243ba))
* **deps:** update fro-bot/agent to v0.125.3 ([#1211](https://github.com/marcusrbrown/systematic/issues/1211)) ([b1cdfb0](https://github.com/marcusrbrown/systematic/commit/b1cdfb0536c8056b07c27516d939d7d2d7474318))

## [3.26.0](https://github.com/marcusrbrown/systematic/compare/v3.25.2...v3.26.0) (2026-10-24)

### Features

* **skills:** add a skill for attaching screenshots to pull requests ([#1210](https://github.com/marcusrbrown/systematic/issues/1210)) ([c0d5f85](https://github.com/marcusrbrown/systematic/commit/c0d5f854b84469e70708d1598945798c71b3b882))

### Bug Fixes

* **security:** patch Mermaid's DOMPurify sanitizer ([#1208](https://github.com/marcusrbrown/systematic/issues/1208)) ([03fd7d4](https://github.com/marcusrbrown/systematic/commit/03fd7d4d8a3c2e34e40e317fa9137a5cc079a2c6))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.125.2 ([#1204](https://github.com/marcusrbrown/systematic/issues/1204)) ([01c4b00](https://github.com/marcusrbrown/systematic/commit/01c4b00b132a10e315f36e1f13d523a38362603c))

## [3.25.2](https://github.com/marcusrbrown/systematic/compare/v3.25.1...v3.25.2) (2026-10-22)

### Bug Fixes

* **review:** let ce:review runs with more than 32 findings finish ([#1205](https://github.com/marcusrbrown/systematic/issues/1205)) ([e2546a0](https://github.com/marcusrbrown/systematic/commit/e2546a04f0c683390c6214fb1c23223a135e4594))

### Documentation

* **solutions:** record why ce:review runs over 32 findings died at merge ([#1207](https://github.com/marcusrbrown/systematic/issues/1207)) ([3436a22](https://github.com/marcusrbrown/systematic/commit/3436a22ec48b091611b00b043566f1caca0d5d22))

## [3.25.1](https://github.com/marcusrbrown/systematic/compare/v3.25.0...v3.25.1) (2026-10-22)

### Bug Fixes

* **release:** retry transient GitHub API errors in the release gate ([#1202](https://github.com/marcusrbrown/systematic/issues/1202)) ([2715a49](https://github.com/marcusrbrown/systematic/commit/2715a49cbdcb45d2878150c652da58a5d15ec27d))

## [3.25.0](https://github.com/marcusrbrown/systematic/compare/v3.24.2...v3.25.0) (2026-10-22)

### Features

* **pi:** ship Systematic personas as pi-subagents package agents ([#1199](https://github.com/marcusrbrown/systematic/issues/1199)) ([8805a97](https://github.com/marcusrbrown/systematic/commit/8805a97cc6e1dbf4a0e3a359ae3c659c90df91c0))

### Bug Fixes

* **pi:** honor disabled skills and agents on Pi ([#1196](https://github.com/marcusrbrown/systematic/issues/1196)) ([cb69d73](https://github.com/marcusrbrown/systematic/commit/cb69d73d669df17a648f977cc0dbf0cf2002f5ae))
* **security:** bound Markdownlint parser denial of service ([#1190](https://github.com/marcusrbrown/systematic/issues/1190)) ([837134a](https://github.com/marcusrbrown/systematic/commit/837134a1c645f95eed0146a052727c3668d0d6d4))
* **security:** patch Vite Windows editor command injection ([#1191](https://github.com/marcusrbrown/systematic/issues/1191)) ([8df5d81](https://github.com/marcusrbrown/systematic/commit/8df5d812cd9bcd4e7cba1ec0018263e3257c1806))

### Documentation

* **solutions:** record packaged Pi personas, once-per-process warnings and completed-step rollback ([#1200](https://github.com/marcusrbrown/systematic/issues/1200)) ([872bef0](https://github.com/marcusrbrown/systematic/commit/872bef0c5a31e306646a736be8d47f2fc0bfe30f))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.43.0 ([#1198](https://github.com/marcusrbrown/systematic/issues/1198)) ([d58f157](https://github.com/marcusrbrown/systematic/commit/d58f1571f8fbfb1dd5b39c6a176a7e7d5575d0c0))
* **deps:** update dependency vite to ~8.3.0 ([#1194](https://github.com/marcusrbrown/systematic/issues/1194)) ([2772700](https://github.com/marcusrbrown/systematic/commit/27727001bee2c938b926288cabee54b036d690cd))
* **deps:** update fro-bot/agent to v0.125.0 ([#1187](https://github.com/marcusrbrown/systematic/issues/1187)) ([9431f8a](https://github.com/marcusrbrown/systematic/commit/9431f8ad59b69eaccbae66d74e00bbe4e9cd504b))
* **deps:** update github/codeql-action action to v4.39.1 ([#1192](https://github.com/marcusrbrown/systematic/issues/1192)) ([1b76cdd](https://github.com/marcusrbrown/systematic/commit/1b76cdd6bb81c02b454b614b80b008dbb9f6774c))
* **opencode:** update .gitignore and remove package-lock.json ([#1195](https://github.com/marcusrbrown/systematic/issues/1195)) ([5bdd3f6](https://github.com/marcusrbrown/systematic/commit/5bdd3f64760860cfe4a9dc549f593c4c83b76a51))

## [3.24.2](https://github.com/marcusrbrown/systematic/compare/v3.24.1...v3.24.2) (2026-10-21)

### Build System

* **deps:** update Pi to v1 ([#1184](https://github.com/marcusrbrown/systematic/issues/1184)) ([d2e6647](https://github.com/marcusrbrown/systematic/commit/d2e6647b97e95c489bd1df2b4f469e9f5ed8f0c0))

### Tests

* **evals:** give the R2 coverage probe an explicit timeout ([#1186](https://github.com/marcusrbrown/systematic/issues/1186)) ([c2bb180](https://github.com/marcusrbrown/systematic/commit/c2bb1808466dacfcefa1d6dad41279ee9084e911))
* **pi:** ask the pi-subagents Agent tool for an inline result ([#1189](https://github.com/marcusrbrown/systematic/issues/1189)) ([14a12ab](https://github.com/marcusrbrown/systematic/commit/14a12ab828e9facf0101d1fff07465d335e61384))
* **pi:** build before_agent_start fixtures that type on both Pi 0.99 and 1.x ([#1185](https://github.com/marcusrbrown/systematic/issues/1185)) ([cd8c2bc](https://github.com/marcusrbrown/systematic/commit/cd8c2bc8c1514c58e6db134042d7676d856c64df))

### Miscellaneous Chores

* **dev:** update dependency @tintinweb/pi-subagents to v0.22.0 ([#1166](https://github.com/marcusrbrown/systematic/issues/1166)) ([b291bf5](https://github.com/marcusrbrown/systematic/commit/b291bf560f99fedd642adc8e9220fc466a710953))

## [3.24.1](https://github.com/marcusrbrown/systematic/compare/v3.24.0...v3.24.1) (2026-10-20)

### Bug Fixes

* **deps:** update dependency @astrojs/starlight to ^0.42.0 ([#1168](https://github.com/marcusrbrown/systematic/issues/1168)) ([519d5bb](https://github.com/marcusrbrown/systematic/commit/519d5bb903590413d2e99e8f6231e8c276aae491))
* **plugin:** keep loaded skill output visible after OpenCode prunes it ([#1178](https://github.com/marcusrbrown/systematic/issues/1178)) ([1a43e25](https://github.com/marcusrbrown/systematic/commit/1a43e25d2db7f008d717542db75f52a6faeded59))

### Build System

* **deps:** update Pi to v0.99.2 ([#1165](https://github.com/marcusrbrown/systematic/issues/1165)) ([030406b](https://github.com/marcusrbrown/systematic/commit/030406b73ab9f5c4f073df2cb1c4654807b10295))
* **dev:** add the Markdown dependencies Starlight 0.42 needs ([#1183](https://github.com/marcusrbrown/systematic/issues/1183)) ([012da0a](https://github.com/marcusrbrown/systematic/commit/012da0a34f67c770a95d0d45898915f2fb046d0b))

### Documentation

* **solutions:** record how to test host prune from a plugin ([#1180](https://github.com/marcusrbrown/systematic/issues/1180)) ([dc79ac8](https://github.com/marcusrbrown/systematic/commit/dc79ac8bc8adab15dc4e341a9f2c3ea49dcc14be))
* **solutions:** record the config-key removal pattern and two release-automation races ([#1172](https://github.com/marcusrbrown/systematic/issues/1172)) ([913c2c6](https://github.com/marcusrbrown/systematic/commit/913c2c69508d490a460220212d31895ed6903264))
* **solutions:** record the queue: max fix for cancelled Renovate checks ([#1176](https://github.com/marcusrbrown/systematic/issues/1176)) ([041aeaf](https://github.com/marcusrbrown/systematic/commit/041aeaf9e74c70b048dfd86d6e9bcd170a6ec064))

### Tests

* **config-schema:** keep the version fixture's git commands out of an inherited repository ([#1174](https://github.com/marcusrbrown/systematic/issues/1174)) ([265948a](https://github.com/marcusrbrown/systematic/commit/265948a6ff8d36da80fed21c4240fe404b55a406))
* isolate eval cleanup fixture Git initialization ([#1173](https://github.com/marcusrbrown/systematic/issues/1173)) ([41f57ec](https://github.com/marcusrbrown/systematic/commit/41f57ec73e011ba30fc9c71fbc9b37038cb680d6))
* **pi:** derive the delegate tool's execute context from the tool definition ([#1182](https://github.com/marcusrbrown/systematic/issues/1182)) ([885cd5c](https://github.com/marcusrbrown/systematic/commit/885cd5cdebab7b6215e3bbec4f3f30c4d6415287))

### Continuous Integration

* **content-integrity:** verify path:line citations in solution docs ([#1181](https://github.com/marcusrbrown/systematic/issues/1181)) ([6d2d12a](https://github.com/marcusrbrown/systematic/commit/6d2d12a61f11e96f03a002c3c6466f014531f253))
* **release:** replace the release PR's merge subject when re-arming auto-merge ([#1170](https://github.com/marcusrbrown/systematic/issues/1170)) ([db76640](https://github.com/marcusrbrown/systematic/commit/db76640dd9168fcde4b027a7c501e94fb50e89b8))

### Miscellaneous Chores

* **deps:** update bfra-me/.github to v4.41.0 ([#1171](https://github.com/marcusrbrown/systematic/issues/1171)) ([c1d9d07](https://github.com/marcusrbrown/systematic/commit/c1d9d07de6f6ec653357434727e98700ec8b0cee))
* **deps:** update bfra-me/.github to v4.42.0 ([#1177](https://github.com/marcusrbrown/systematic/issues/1177)) ([066a8ef](https://github.com/marcusrbrown/systematic/commit/066a8ef01821d7902678eb3a462ddb4115828ef4))
* **deps:** update fro-bot/agent to v0.124.1 ([#1175](https://github.com/marcusrbrown/systematic/issues/1175)) ([9c65c71](https://github.com/marcusrbrown/systematic/commit/9c65c719766d1515c9d13f529affc28557e97b17))
* **dev:** update dependency typebox to v1.4.1 ([#1163](https://github.com/marcusrbrown/systematic/issues/1163)) ([c6488f7](https://github.com/marcusrbrown/systematic/commit/c6488f7c4de9317863c68e056313e4a0542f7c38))

## [3.24.0](https://github.com/marcusrbrown/systematic/compare/v3.23.0...v3.24.0) (2026-10-19)

### Features

* **guard:** remove the workflow guard ([#1169](https://github.com/marcusrbrown/systematic/issues/1169)) ([a36df25](https://github.com/marcusrbrown/systematic/commit/a36df2573e1ec0f5e661b5e1325f1f32ed521be3))

### Bug Fixes

* **test:** isolate plugin wiring fixture Git commands ([#1157](https://github.com/marcusrbrown/systematic/issues/1157)) ([2adcc71](https://github.com/marcusrbrown/systematic/commit/2adcc71da5f64378fa6c887ce3ff3e30fc4c641d))

### Build System

* **dev:** update OpenCode to v1.19.3 ([#1154](https://github.com/marcusrbrown/systematic/issues/1154)) ([1a91ea9](https://github.com/marcusrbrown/systematic/commit/1a91ea9b57573cea0b4b4179d5727db2bfe31216))

### Documentation

* **solutions:** describe the sharded host contract job ([#1162](https://github.com/marcusrbrown/systematic/issues/1162)) ([ecba5de](https://github.com/marcusrbrown/systematic/commit/ecba5de3231c8acb25d836ed90182b8758a529bf))

### Continuous Integration

* **host-contract:** run the host contract suite in four timed shards ([#1161](https://github.com/marcusrbrown/systematic/issues/1161)) ([d781d84](https://github.com/marcusrbrown/systematic/commit/d781d8457bdd332dbce385f716d5f368ce5c4ce9))

### Miscellaneous Chores

* **deps:** update bfra-me/.github action to v4.40.0 ([#1155](https://github.com/marcusrbrown/systematic/issues/1155)) ([90bf636](https://github.com/marcusrbrown/systematic/commit/90bf6364fa5afd2ee02e3e5743e7b3f2959c432a))
* **deps:** update fro-bot/agent to v0.124.0 ([#1156](https://github.com/marcusrbrown/systematic/issues/1156)) ([9a81ac0](https://github.com/marcusrbrown/systematic/commit/9a81ac0428e652a44a3d2af5c6897b736ec95c6b))
* **dev:** update dependency agent-browser to v0.39.1 ([#1167](https://github.com/marcusrbrown/systematic/issues/1167)) ([f253766](https://github.com/marcusrbrown/systematic/commit/f253766ddf4fb200317f50beba435bf3043320af))

## [3.23.0](https://github.com/marcusrbrown/systematic/compare/v3.22.7...v3.23.0) (2026-10-19)

### Features

* **guard:** turn the workflow guard off by default ([#1158](https://github.com/marcusrbrown/systematic/issues/1158)) ([317e7ed](https://github.com/marcusrbrown/systematic/commit/317e7edd0fdaed1a301d81995e3812559e02b8ed))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.123.1 ([#1150](https://github.com/marcusrbrown/systematic/issues/1150)) ([7d67734](https://github.com/marcusrbrown/systematic/commit/7d67734312087fc0470d9baa921772f814a58a2e))

## [3.22.7](https://github.com/marcusrbrown/systematic/compare/v3.22.6...v3.22.7) (2026-10-18)

### Bug Fixes

* **observer:** read submodule and nested repository contents in the local snapshot ([#1151](https://github.com/marcusrbrown/systematic/issues/1151)) ([52ce22b](https://github.com/marcusrbrown/systematic/commit/52ce22bb8cb8a7f6dc592f1dfc96bd8195ee53cc))

## [3.22.6](https://github.com/marcusrbrown/systematic/compare/v3.22.5...v3.22.6) (2026-10-18)

### Bug Fixes

* **guard:** fence core observations against redeclaration and keep seed timeouts visible ([#1144](https://github.com/marcusrbrown/systematic/issues/1144)) ([3e5667b](https://github.com/marcusrbrown/systematic/commit/3e5667b4a5521b4a7f0f9a86783cf4cd6ec64374))
* **test:** isolate workflow guard fixture Git commands ([#1148](https://github.com/marcusrbrown/systematic/issues/1148)) ([95a761c](https://github.com/marcusrbrown/systematic/commit/95a761cc15d2a5338fac0a0500ead66d275c0590))

### Documentation

* **solutions:** record the declaration fence and the propagated-baseline seed rule ([#1146](https://github.com/marcusrbrown/systematic/issues/1146)) ([e70b070](https://github.com/marcusrbrown/systematic/commit/e70b070720c06868d5ad7cb90455c9d039faaa15))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.123.0 ([#1149](https://github.com/marcusrbrown/systematic/issues/1149)) ([c0cdb25](https://github.com/marcusrbrown/systematic/commit/c0cdb25ba6923707ab42dbcc9b3037fba5c69e3a))
* **dev:** update dependency playwright to v1.64.1 ([#1141](https://github.com/marcusrbrown/systematic/issues/1141)) ([d1533e5](https://github.com/marcusrbrown/systematic/commit/d1533e56fd8fba54a836a28d59a63e7d4a0b802d))

## [3.22.5](https://github.com/marcusrbrown/systematic/compare/v3.22.4...v3.22.5) (2026-10-17)

### Bug Fixes

* **guard:** block the unit instead of disabling the guard when the worktree breaks a snapshot ([#1134](https://github.com/marcusrbrown/systematic/issues/1134)) ([e1ef220](https://github.com/marcusrbrown/systematic/commit/e1ef22055ffb811a80a69e03f2cf361dccd3e7dd))
* **guard:** do not receipt a verification that overlapped another local call ([#1142](https://github.com/marcusrbrown/systematic/issues/1142)) ([5cad8aa](https://github.com/marcusrbrown/systematic/commit/5cad8aa588b5727d99c555fdf56c73843a1cf95d))
* **guard:** isolate operation timeouts and rejected pushes to the one call instead of disabling the guard ([#1138](https://github.com/marcusrbrown/systematic/issues/1138)) ([6983602](https://github.com/marcusrbrown/systematic/commit/69836021c1d85ceba02672f35ee9af9f80cd03cf))
* **security:** patch transitive YAML denial of service ([#1137](https://github.com/marcusrbrown/systematic/issues/1137)) ([4fa8c8c](https://github.com/marcusrbrown/systematic/commit/4fa8c8c6cc64b4a2f5766b8fbdfc6346a9e9edef))
* **security:** preserve release client's undici connection checks ([#1139](https://github.com/marcusrbrown/systematic/issues/1139)) ([ef0decf](https://github.com/marcusrbrown/systematic/commit/ef0decf2359a53593a5110b346d33e512f57870e))

### Documentation

* **solutions:** record how transient operation timeouts and rejected pushes stay confined to one call ([#1140](https://github.com/marcusrbrown/systematic/issues/1140)) ([e97c59f](https://github.com/marcusrbrown/systematic/commit/e97c59f7b682eb1a448c98f2bb5a23f145da5864))
* **solutions:** record the recoverable snapshot block, the async-commit version fence, and unprovable defensive checks ([#1136](https://github.com/marcusrbrown/systematic/issues/1136)) ([b5eea14](https://github.com/marcusrbrown/systematic/commit/b5eea14b01475ee06679c8334f49e0e32f9e95f6))
* **solutions:** record why a verification that overlapped another local call is sealed ([#1143](https://github.com/marcusrbrown/systematic/issues/1143)) ([b6e45c5](https://github.com/marcusrbrown/systematic/commit/b6e45c5b4669067adb3aa814e2ac3f50ba800c52))

### Miscellaneous Chores

* **dev:** update dependency typebox to v1.3.37 ([#1133](https://github.com/marcusrbrown/systematic/issues/1133)) ([56cddff](https://github.com/marcusrbrown/systematic/commit/56cddff54eb87b9ccfba4da526f67eca3cac016f))

## [3.22.4](https://github.com/marcusrbrown/systematic/compare/v3.22.3...v3.22.4) (2026-10-15)

### Bug Fixes

* **guard:** stop the operation observer from reading a changed worktree as unchanged ([#1129](https://github.com/marcusrbrown/systematic/issues/1129)) ([5a4ed40](https://github.com/marcusrbrown/systematic/commit/5a4ed40bba271f75a778ca0b0c7dfa9b19ba232a))
* **security:** patch PostCSS Nano ID denial of service ([#1127](https://github.com/marcusrbrown/systematic/issues/1127)) ([6f23f58](https://github.com/marcusrbrown/systematic/commit/6f23f5820bb5dd95badb7d6a0d90c7fb3c9e8e22))

### Documentation

* **solutions:** record the digest collapse, release gate, brokered push and action pin fixes ([#1122](https://github.com/marcusrbrown/systematic/issues/1122)) ([1709656](https://github.com/marcusrbrown/systematic/commit/1709656d64fbba2a45a0b04d69f3c5f44c1d10dd))
* **solutions:** record the operation observer false-clean fixes and the review-spiral scope cut ([#1130](https://github.com/marcusrbrown/systematic/issues/1130)) ([f812849](https://github.com/marcusrbrown/systematic/commit/f81284966831da6f20e1fa26fd1123e18a6347e0))

### Tests

* **release:** accept any pinned release App token action ([#1121](https://github.com/marcusrbrown/systematic/issues/1121)) ([cef2d11](https://github.com/marcusrbrown/systematic/commit/cef2d1190741a6560d8d1e9fce1fda7ee3d2628e))

### Miscellaneous Chores

* **deps:** update actions/create-github-app-token action to v3.3.0 ([#1102](https://github.com/marcusrbrown/systematic/issues/1102)) ([30ec28b](https://github.com/marcusrbrown/systematic/commit/30ec28bf1f32b706b057ab16bbb1a5938b000c2d))
* **deps:** update fro-bot/agent to v0.122.2 ([#1123](https://github.com/marcusrbrown/systematic/issues/1123)) ([12f3f17](https://github.com/marcusrbrown/systematic/commit/12f3f17841f2147677a9fb75734901a3036aa561))
* **deps:** update github/codeql-action action to v4.39.0 ([#1132](https://github.com/marcusrbrown/systematic/issues/1132)) ([b9f80cf](https://github.com/marcusrbrown/systematic/commit/b9f80cf532d584b35ea5e6bcc1a60e7caa9c8065))

## [3.22.3](https://github.com/marcusrbrown/systematic/compare/v3.22.2...v3.22.3) (2026-10-14)

### Bug Fixes

* **guard:** fingerprint operations and identities of any size ([#1119](https://github.com/marcusrbrown/systematic/issues/1119)) ([d3b9234](https://github.com/marcusrbrown/systematic/commit/d3b923418d7cc032d753cf0b3643b0ab184edc75))
* **guard:** observe operations only while guarded work can use them ([#1116](https://github.com/marcusrbrown/systematic/issues/1116)) ([3632fb2](https://github.com/marcusrbrown/systematic/commit/3632fb2f85676f5e0ded567b8ee2001faf79f941))
* **release:** accept GitHub-signed release commits in the scheduled gate ([#1120](https://github.com/marcusrbrown/systematic/issues/1120)) ([3499d23](https://github.com/marcusrbrown/systematic/commit/3499d23b0bd6668f16c8dc7200d465bc4505d3f0))
* **security:** bound indexed source-map processing ([#1060](https://github.com/marcusrbrown/systematic/issues/1060)) ([6bb89a8](https://github.com/marcusrbrown/systematic/commit/6bb89a8dfc91b70822ea7f277cbf2ce75fb24991))
* **security:** patch Sharp librsvg vulnerability ([#1059](https://github.com/marcusrbrown/systematic/issues/1059)) ([bfcc401](https://github.com/marcusrbrown/systematic/commit/bfcc401bf23ffba32b963dc50541a5a63cd87176))
* **security:** reject injected URI authority components ([#1052](https://github.com/marcusrbrown/systematic/issues/1052)) ([68960f5](https://github.com/marcusrbrown/systematic/commit/68960f5f95da874d837338ab184ba03ed3e8a971))

### Build System

* **dev:** update OpenCode to v1.19.0 ([#1118](https://github.com/marcusrbrown/systematic/issues/1118)) ([f9ffc50](https://github.com/marcusrbrown/systematic/commit/f9ffc5037a9e9d7fdd68f0dad2d51403a2b3da06))

### Continuous Integration

* **fro-bot:** let trusted PR comments deliver fixes through the brokered push ([#1117](https://github.com/marcusrbrown/systematic/issues/1117)) ([15b1ec8](https://github.com/marcusrbrown/systematic/commit/15b1ec85b75fdc8fe5556ffc3d5fd05076527d12))
* **release:** drop the hourly release reconcile ([#1112](https://github.com/marcusrbrown/systematic/issues/1112)) ([6cd8a43](https://github.com/marcusrbrown/systematic/commit/6cd8a43cec3ee3df41f3e50cf956cf82715d220f))

### Miscellaneous Chores

* **deps:** update fro-bot/agent to v0.122.1 ([#1114](https://github.com/marcusrbrown/systematic/issues/1114)) ([ccc204d](https://github.com/marcusrbrown/systematic/commit/ccc204d39ef8509cc890b791ccafc0e34e769d9e))
* **lint:** align Biome schema with installed release ([#1056](https://github.com/marcusrbrown/systematic/issues/1056)) ([113a0e3](https://github.com/marcusrbrown/systematic/commit/113a0e32150abb7fb0740ff41cf32cc5bff26fad))

## [3.22.2](https://github.com/marcusrbrown/systematic/compare/v3.22.1...v3.22.2) (2026-10-13)

### Bug Fixes

* **guard:** only allowlisted skills activate a workflow epoch ([#1107](https://github.com/marcusrbrown/systematic/issues/1107)) ([3fb1b4b](https://github.com/marcusrbrown/systematic/commit/3fb1b4b916ee5b568d8dcde90bf310083eef1042))
* **skills:** name only skills the resolver can load ([#1111](https://github.com/marcusrbrown/systematic/issues/1111)) ([f6e6cad](https://github.com/marcusrbrown/systematic/commit/f6e6cad5a2482fb91b03ca9021123d64c9b429bc))
* **skills:** resolve bundled workflow handoff targets ([#1110](https://github.com/marcusrbrown/systematic/issues/1110)) ([a501c5a](https://github.com/marcusrbrown/systematic/commit/a501c5a68720a9638277c7303c45f7b07f872343))

### Tests

* **guard:** prove the large non-allowlisted skill load succeeded ([#1109](https://github.com/marcusrbrown/systematic/issues/1109)) ([63f09d8](https://github.com/marcusrbrown/systematic/commit/63f09d803b94065027aec457a183e7d1b898582a))

## [3.22.1](https://github.com/marcusrbrown/systematic/compare/v3.22.0...v3.22.1) (2026-10-13)

### Bug Fixes

* **deps:** update dependency web-tree-sitter to v0.27.1 ([#1085](https://github.com/marcusrbrown/systematic/issues/1085)) ([c95b217](https://github.com/marcusrbrown/systematic/commit/c95b2172c788d0a98c581c9e11ac9923dc9744b8))
* **guard:** keep the workflow guard available in large repositories and record why it is not ([#1101](https://github.com/marcusrbrown/systematic/issues/1101)) ([5480af4](https://github.com/marcusrbrown/systematic/commit/5480af4a8cf03181c943254e4a1b1c6e0efde955))

### Continuous Integration

* **release:** open the release pull request when nothing is published ([#1103](https://github.com/marcusrbrown/systematic/issues/1103)) ([20c2028](https://github.com/marcusrbrown/systematic/commit/20c20283c70a9c18cb05f33764a8c7e74f02df0f))
* **release:** publish only through the gated release with npm OIDC ([#1100](https://github.com/marcusrbrown/systematic/issues/1100)) ([15eca8f](https://github.com/marcusrbrown/systematic/commit/15eca8fbde96638fc912872660b830e4a185585e))
