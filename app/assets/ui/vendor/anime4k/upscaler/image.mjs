import PassThrough from "../glsl/passthrough.mjs";
import { createTexture, isFloatLinearTextureSupported } from "../utils/index.mjs";
// src/upscaler/image.ts
const texSourceResolution = (source) => {
	const ImageBitmap = self.ImageBitmap ?? class {};
	const HTMLVideoElement = self.HTMLVideoElement ?? class {};
	const VideoFrame = self.VideoFrame ?? class {};
	if (source instanceof ImageBitmap) return [source.width, source.height];
	if (source instanceof HTMLVideoElement) return [source.videoWidth, source.videoHeight];
	if (source instanceof VideoFrame) return [source.displayWidth, source.displayHeight];
	return [source.width, source.height];
};
const isDOM = (canvas) => {
	return canvas instanceof (self.HTMLCanvasElement ?? class {});
};
const getContext = (canvas, options) => {
	if (canvas == null) return null;
	if (isDOM(canvas)) return canvas.getContext("webgl", options);
	else return canvas.getContext("webgl", options);
};
var ImageUpscaler = class ImageUpscaler {
	source = null;
	canvas = null;
	gl = null;
	scale = null;
	config;
	textures = /* @__PURE__ */ new Map();
	in_texture = null;
	native_texture = null;
	output_texture = null;
	framebuffer = null;
	programs = null;
	passthrough = null;
	rendered = false;
	contextLostHandler = this.contextLost.bind(this);
	contextRestoredHandler = this.contextRestored.bind(this);
	supported;
	constructor(config) {
		this.supported = ImageUpscaler.isSupported();
		this.config = config;
	}
	static isSupported() {
		const gl = new OffscreenCanvas(0, 0).getContext("webgl");
		const ok = gl != null && isFloatLinearTextureSupported(gl);
		gl?.getExtension("WEBGL_lose_context")?.loseContext();
		return ok;
	}
	setupWebGL() {
		if (this.gl == null) return;
		const gl = this.gl;
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.STENCIL_TEST);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		this.in_texture = createTexture(gl, gl.LINEAR);
		this.native_texture = createTexture(gl, gl.LINEAR);
		this.output_texture = createTexture(gl, gl.LINEAR);
		this.framebuffer = gl.createFramebuffer();
		this.programs = this.config.map((constuctor) => new constuctor(gl));
		this.scale = null;
		this.passthrough = new PassThrough(gl);
	}
	teardownWebGL() {
		(this.programs ?? []).forEach((program) => program.destroy());
		this.programs = null;
		this.passthrough?.destroy();
		this.passthrough = null;
		this.gl?.deleteFramebuffer(this.framebuffer);
		this.framebuffer = null;
		this.gl?.deleteTexture(this.in_texture);
		this.gl?.deleteTexture(this.native_texture);
		this.gl?.deleteTexture(this.output_texture);
		this.in_texture = this.native_texture = this.output_texture = null;
		this.textures.clear();
	}
	contextLost(e) {
		e.preventDefault();
		this.teardownWebGL();
	}
	contextRestored(_) {
		this.setupWebGL();
		this.adjustCanvasSize();
		if (!this.rendered) return;
		try {
			this.upscale();
		} catch {}
	}
	upscale() {
		if (!this.supported) return;
		if (!this.source) return;
		if (!this.canvas) return;
		if (!this.gl) return;
		if (!this.framebuffer) return;
		if (!this.programs) return;
		if (!this.passthrough) return;
		const gl = this.gl;
		const framebuffer = this.framebuffer;
		const in_texture = this.in_texture;
		if (!in_texture) return;
		gl.bindTexture(gl.TEXTURE_2D, in_texture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.source);
		gl.bindTexture(gl.TEXTURE_2D, null);
		const native_texture = this.native_texture;
		if (!native_texture) return;
		const output_texture = this.output_texture;
		if (!output_texture) return;
		const [in_width, in_height] = texSourceResolution(this.source);
		const out_width = this.canvas.width, out_height = this.canvas.height;
		{
			const native = this.textures.get("NATIVE");
			if (native == null || native.width !== in_width || native.height !== in_height) this.textures.set("NATIVE", {
				texture: native_texture,
				width: in_width,
				height: in_height
			});
		}
		{
			const output = this.textures.get("OUTPUT");
			if (output == null || output.width !== out_width || output.height !== out_height) this.textures.set("OUTPUT", {
				texture: output_texture,
				width: out_width,
				height: out_height
			});
		}
		{
			const main = this.textures.get("MAIN");
			if (main == null || main.width !== in_width || main.height !== in_height) this.textures.set("MAIN", {
				texture: in_texture,
				width: in_width,
				height: in_height
			});
		}
		this.programs.forEach((program) => program.hook_MAIN(this.textures, framebuffer));
		if (this.textures.has("MAIN")) {
			const MAIN = this.textures.get("MAIN");
			this.textures.set("PREKERNEL", MAIN);
			this.textures.delete("MAIN");
			this.programs.forEach((program) => program.hook_PREKERNEL(this.textures, framebuffer));
		}
		this.passthrough.render(this.textures.get("PREKERNEL"), out_width, out_height);
		gl.flush();
		this.rendered = true;
		if (isDOM(this.canvas)) this.canvas.style.visibility = "visible";
	}
	attachSource(source, canvas) {
		this.detachSource();
		this.source = source;
		this.canvas = canvas;
		this.canvas.addEventListener("webglcontextlost", this.contextLostHandler);
		this.canvas.addEventListener("webglcontextrestored", this.contextRestoredHandler);
		this.gl = getContext(canvas, {
			premultipliedAlpha: false,
			stencil: false,
			depth: false
		});
		if (this.gl && isFloatLinearTextureSupported(this.gl)) {
			this.setupWebGL();
			this.adjustCanvasSize();
		} else this.detachSource();
	}
	detachSource() {
		this.teardownWebGL();
		this.canvas?.removeEventListener("webglcontextlost", this.contextLostHandler);
		this.canvas?.removeEventListener("webglcontextrestored", this.contextRestoredHandler);
		this.gl = null;
		if (this.canvas && isDOM(this.canvas)) this.canvas.style.visibility = "hidden";
		this.source = null;
		this.canvas = null;
		this.rendered = false;
	}
	adjustCanvasSize() {
		if (!this.source) return;
		if (!this.canvas) return;
		if (this.scale == null) {
			let w = 1, h = 1;
			for (const program of this.programs ?? []) {
				const [x, y] = program.magnification();
				w *= x;
				h *= y;
			}
			this.scale = [w, h];
		}
		const [in_width, in_height] = texSourceResolution(this.source);
		this.canvas.width = in_width * this.scale[0];
		this.canvas.height = in_height * this.scale[1];
		if (isDOM(this.canvas)) this.canvas.style.pointerEvents = "none";
	}
};
export { ImageUpscaler as default };

//# sourceMappingURL=image.mjs.map