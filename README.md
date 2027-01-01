# Scancat Blood

[Scan or import on your phone](https://nipunbatra.github.io/scancat-blood/) · [Test the two engines](https://nipunbatra.github.io/scancat-blood/compare/) · [Use the JS fallback](https://nipunbatra.github.io/scancat-blood/?engine=js)

This standalone preview keeps the [original Scancat](https://nipunbatra.github.io/scancat/) available. The bundled baseline is pinned at [71cb3e2](https://github.com/nipunbatra/scancat/commit/71cb3e224cda89f7a4fc5688f09643377595461a).

## Try it

1. Start with **Try this page**. Select the camera only when you want live scanning. Import or paste JPG, PNG and WebP photos in batches.
2. Check the crop and any warnings for dark, low-detail or blurred pages. You can retake a page or move it within the stack.
3. With two or more scans, choose **Compare pages**. Switch to Overlay to blend between versions. The overlay fits each scan within the same area. It does not register images or read text.
4. To cover private details, edit a page, select **redact** and drag across each region. Leave a margin. Applying makes a flattened image the new working source for that page. It cannot be undone in the stack. Your original file stays unchanged. Review every page before sharing. There is no OCR or automatic protection against missed content.
5. Check the output sizes, then download a PDF or individual JPEGs. Supported devices can share a PDF through their native share sheet.

## Runtime

The scanner processes photos in this tab. There are no uploads or analytics. Scans are temporary. Export before reloading. After the initial load, the app works offline while the tab stays open. Use a secure browser context for the camera. The demo and comparison work without camera access.

The scanner's runtime assets total **136.6 kB** uncompressed, including an **11.5 kB** WebAssembly module compiled from [Blood](blood/src/scan.blood). The original scanner totals 84.0 kB. See the [per-file sizes](compare/sizes.json). These totals include the font and icon. Comparison assets, documentation and the second scanner are separate.

For the on-device test, both workers get identical pixels and crop coordinates. The reported times are the median of nine warm worker runs. Camera, decoding, JPEG encoding and export are excluded. The comparison limits the input to 1600 px on its long side. Real scans can export up to 2600 px. A missing or unsupported WASM module automatically selects the JavaScript path.

## Run locally

Serve this directory with a local static server, for example with `python3 -m http.server 8080 --bind 127.0.0.1`. Open [the scanner](http://127.0.0.1:8080/) or [the comparison](http://127.0.0.1:8080/compare/). Rebuild the optional WASM module using `sh blood/build.sh` with Blood 0.0.30 and LLVM/LLD 22 installed. The 0.0.27 build produced the same bytes.

[MIT](LICENSE). Archivo Black is distributed under the SIL Open Font License.
