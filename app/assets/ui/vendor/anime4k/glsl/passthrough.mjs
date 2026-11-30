import { createFragmentShader, createProgram, createRectangleBuffer, createVertexShader, enableVertexAttribArray } from "../utils/index.mjs";
// src/glsl/passthrough.ts
const flip = `
precision highp float;

attribute vec2 a_position;
attribute vec2 a_texture_coord;

uniform vec2 u_resolution;

varying vec2 v_texture_coord;

void main() {
  // convert the rectangle from pixels to 0.0 to 1.0
  vec2 zeroToOne = a_position / u_resolution;

  // convert from 0->1 to 0->2
  vec2 zeroToTwo = zeroToOne * 2.0;

  // convert from 0->2 to -1->+1 (clipspace)
  vec2 clipSpace = zeroToTwo - 1.0;

  gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1);

  // pass the texCoord to the fragment shader
  // The GPU will interpolate this value between points.
  v_texture_coord = a_texture_coord;
}
`;
const pass = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
precision mediump sampler2D;

uniform sampler2D u_image;

varying vec2 v_texture_coord;

void main() {
  gl_FragColor = texture2D(u_image, v_texture_coord);
}
`;
var PassThrough = class {
	gl;
	program;
	resolutionLocation;
	sourceTextureLocation;
	aPositionLocation;
	aTextureCoordLocation;
	texcoordBuffer;
	positionBuffer = null;
	cachedWidth = null;
	cachedHeight = null;
	constructor(gl) {
		this.gl = gl;
		this.program = createProgram(gl, createVertexShader(gl, flip), createFragmentShader(gl, pass));
		this.texcoordBuffer = createRectangleBuffer(gl, 0, 0, 1, 1);
		this.resolutionLocation = gl.getUniformLocation(this.program, "u_resolution");
		this.sourceTextureLocation = gl.getUniformLocation(this.program, "u_image");
		this.aPositionLocation = gl.getAttribLocation(this.program, "a_position");
		gl.enableVertexAttribArray(this.aPositionLocation);
		this.aTextureCoordLocation = gl.getAttribLocation(this.program, "a_texture_coord");
		gl.enableVertexAttribArray(this.aTextureCoordLocation);
	}
	destroy() {
		const gl = this.gl;
		if (this.program != null) gl.deleteProgram(this.program);
		if (this.texcoordBuffer != null) gl.deleteBuffer(this.texcoordBuffer);
		if (this.positionBuffer != null) gl.deleteBuffer(this.positionBuffer);
	}
	render(texture, out_width, out_height) {
		const gl = this.gl;
		const texcoordBuffer = this.texcoordBuffer;
		if (!texcoordBuffer) return;
		const { texture: in_texture } = texture;
		{
			gl.viewport(0, 0, out_width, out_height);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, in_texture);
			gl.useProgram(this.program);
			if (this.positionBuffer == null) this.positionBuffer = createRectangleBuffer(gl, 0, 0, out_width, out_height);
			else if (this.cachedWidth !== out_width || this.cachedHeight !== out_height) {
				gl.deleteBuffer(this.positionBuffer);
				this.positionBuffer = createRectangleBuffer(gl, 0, 0, out_width, out_height);
			}
			const positionBuffer = this.positionBuffer;
			enableVertexAttribArray(gl, this.aPositionLocation, positionBuffer);
			enableVertexAttribArray(gl, this.aTextureCoordLocation, texcoordBuffer);
			gl.uniform2f(this.resolutionLocation, out_width, out_height);
			gl.uniform1i(this.sourceTextureLocation, 0);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			this.cachedWidth = out_width;
			this.cachedHeight = out_height;
		}
	}
};
export { PassThrough as default };

//# sourceMappingURL=passthrough.mjs.map