// src/utils/index.ts
const createShader = (gl, type, source) => {
	const shader = gl.createShader(type);
	if (!shader) return null;
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
	console.warn(gl.getShaderInfoLog(shader));
	gl.deleteShader(shader);
	return null;
};
const createVertexShader = (gl, source) => {
	return createShader(gl, gl.VERTEX_SHADER, source);
};
const createFragmentShader = (gl, source) => {
	return createShader(gl, gl.FRAGMENT_SHADER, source);
};
const createProgram = (gl, vertexShader, fragmentShader) => {
	const program = gl.createProgram();
	if (!program) return null;
	gl.attachShader(program, vertexShader);
	gl.attachShader(program, fragmentShader);
	gl.linkProgram(program);
	if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
		gl.deleteShader(vertexShader);
		gl.deleteShader(fragmentShader);
		return program;
	}
	console.warn(gl.getProgramInfoLog(program));
	gl.deleteProgram(program);
	return null;
};
const createTexture = (gl, type) => {
	const texture = gl.createTexture();
	if (!texture) return null;
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, type);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, type);
	gl.bindTexture(gl.TEXTURE_2D, null);
	return texture;
};
const fillEmptyTexture = (gl, texture, width, height) => {
	const tex_half_float = gl.getExtension("OES_texture_half_float");
	const can_linear_and_color_half_float = gl.getExtension("OES_texture_half_float_linear") != null && gl.getExtension("EXT_color_buffer_half_float") != null;
	const use_half_float = tex_half_float != null && can_linear_and_color_half_float;
	if (!use_half_float) {
		gl.getExtension("OES_texture_float");
		gl.getExtension("OES_texture_float_linear");
		gl.getExtension("WEBGL_color_buffer_float");
	}
	const type = use_half_float ? tex_half_float.HALF_FLOAT_OES : gl.FLOAT;
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, type, null);
	gl.bindTexture(gl.TEXTURE_2D, null);
};
const isFloatLinearTextureSupported = (gl) => {
	const half_float = gl.getExtension("OES_texture_half_float") != null && gl.getExtension("OES_texture_half_float_linear") != null && gl.getExtension("EXT_color_buffer_half_float") != null;
	const float = gl.getExtension("OES_texture_float") != null && gl.getExtension("OES_texture_float_linear") != null && gl.getExtension("WEBGL_color_buffer_float") != null;
	return half_float || float;
};
const createRectangleBuffer = (gl, sx, sy, dx, dy) => {
	const buffer = gl.createBuffer();
	if (!buffer) return null;
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
		sx,
		sy,
		dx,
		sy,
		sx,
		dy,
		sx,
		dy,
		dx,
		sy,
		dx,
		dy
	]), gl.STATIC_DRAW);
	gl.bindBuffer(gl.ARRAY_BUFFER, null);
	return buffer;
};
const enableVertexAttribArray = (gl, location, buffer) => {
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
	gl.bindBuffer(gl.ARRAY_BUFFER, null);
};
export { createFragmentShader, createProgram, createRectangleBuffer, createTexture, createVertexShader, enableVertexAttribArray, fillEmptyTexture, isFloatLinearTextureSupported };

//# sourceMappingURL=index.mjs.map