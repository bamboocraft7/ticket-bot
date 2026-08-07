const actions = {};

function registerActions(impl) {
  Object.assign(actions, impl);
}

module.exports = { registerActions, getActions: () => actions };
