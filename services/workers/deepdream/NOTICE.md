# DeepDream reference reconstruction

The gradient-ascent and octave logic in `runtime.py` is adapted from Google’s
`dream.ipynb` at commit `bbc2ddf9e7632cc3f4d3e70211e85ae7169f366f`.
Original authors: Alexander Mordvintsev, Christopher Olah and Mike Tyka / Google (2015).
Original code is available under Apache License 2.0:
https://github.com/google/deepdream/blob/bbc2ddf9e7632cc3f4d3e70211e85ae7169f366f/LICENSE

The separate Debian Caffe software, BVLC ImageNet GoogLeNet weights and curated
CC0 photographs keep their own provenance. No weight-license clearance is implied.
G28 supplied the curated source resolver; Codex owns runtime integration.
