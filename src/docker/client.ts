import Docker from 'dockerode';

let docker: Docker | null = null;

export const getDockerClient = (): Docker => {
  if (!docker) {
    // An unresponsive daemon must not hang a dashboard.
    docker = new Docker({ timeout: Number(process.env.DOCKER_CLIENT_TIMEOUT) || 25000 });
  }
  return docker;
};

export const checkDockerConnection = async (): Promise<{ connected: boolean; containerCount: number }> => {
  try {
    const client = getDockerClient();
    const info = await client.info();
    return {
      connected: true,
      containerCount: info.ContainersRunning || 0,
    };
  } catch (error) {
    return {
      connected: false,
      containerCount: 0,
    };
  }
};
