/** Orbis names take precedence; older installations can keep their existing environment. */
export function orbisEnvironment(env, name) {
    return env[`ORBIS_${name}`] ?? env[`PI_REMOTE_${name}`];
}
