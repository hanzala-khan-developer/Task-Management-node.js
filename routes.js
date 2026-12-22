const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const { User, Task, Comment, Notification } = require('./models');
const { auth, onlyManager } = require('./auth');

const upload = multer({ dest: path.join(__dirname, 'uploads') });

// Auth
router.post('/auth/register', async (req, res) => {
  try {
    const { name, email, password, role, department } = req.body;
    const exists = await User.findOne({ email });
    if (exists) return res.status(400).json({ message: 'Email already exists' });

    const hash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name,
      email,
      password: hash,
      role: role === 'manager' ? 'manager' : 'employee',
      department: department || ''
    });

    res.status(201).json({ id: user._id, name: user.name, email: user.email, role: user.role });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, name: user.name, email: user.email, role: user.role } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Employees (Manager)
router.get('/users/employees', auth, onlyManager, async (req, res) => {
  const users = await User.find({ role: 'employee' }).select('-password');
  res.json(users);
});

// File Upload
router.post('/uploads', auth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'No file uploaded' });
  res.status(201).json({
    fileName: req.file.originalname,
    fileUrl: `/uploads/${req.file.filename}`
  });
});

// Tasks
router.post('/tasks', auth, onlyManager, async (req, res) => {
  try {
    const task = await Task.create({ ...req.body, createdBy: req.user.id });
    await Notification.create({
      userId: task.assignedTo,
      taskId: task._id,
      message: `New task assigned: ${task.title}`,
      type: 'assignment'
    });
    res.status(201).json(task);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.get('/tasks', auth, async (req, res) => {
  const filter = req.user.role === 'manager' ? {} : { assignedTo: req.user.id };
  if (req.query.status) filter.status = req.query.status;
  if (req.query.priority) filter.priority = req.query.priority;

  const tasks = await Task.find(filter)
    .populate('assignedTo', 'name email department')
    .populate('createdBy', 'name email')
    .sort({ dueDate: 1 });

  // Mark overdue automatically
  const now = new Date();
  for (const t of tasks) {
    if (t.status !== 'Completed' && t.status !== 'Overdue' && new Date(t.dueDate) < now) {
      t.status = 'Overdue';
      await t.save();
      await Notification.create({
        userId: t.assignedTo._id,
        taskId: t._id,
        message: `Task overdue: ${t.title}`,
        type: 'deadline'
      });
    }
  }

  res.json(tasks);
});

router.get('/tasks/:id', auth, async (req, res) => {
  const task = await Task.findById(req.params.id).populate('assignedTo createdBy', 'name email role');
  if (!task) return res.status(404).json({ message: 'Task not found' });
  if (req.user.role !== 'manager' && String(task.assignedTo._id) !== req.user.id) {
    return res.status(403).json({ message: 'Forbidden' });
  }
  const comments = await Comment.find({ taskId: task._id }).populate('userId', 'name role').sort({ createdAt: 1 });
  res.json({ task, comments });
});

router.put('/tasks/:id', auth, async (req, res) => {
  const task = await Task.findById(req.params.id);
  if (!task) return res.status(404).json({ message: 'Task not found' });
  if (req.user.role !== 'manager' && String(task.assignedTo) !== req.user.id) {
    return res.status(403).json({ message: 'Forbidden' });
  }

  const fields = req.user.role === 'manager'
    ? ['title', 'description', 'assignedTo', 'priority', 'status', 'startDate', 'dueDate', 'subtasks', 'attachments']
    : ['status', 'subtasks'];

  for (const key of fields) {
    if (req.body[key] !== undefined) task[key] = req.body[key];
  }

  await task.save();
  await Notification.create({
    userId: task.createdBy,
    taskId: task._id,
    message: `Task updated: ${task.title} (${task.status})`,
    type: 'status_change'
  });

  res.json(task);
});

router.delete('/tasks/:id', auth, onlyManager, async (req, res) => {
  const task = await Task.findByIdAndDelete(req.params.id);
  if (!task) return res.status(404).json({ message: 'Task not found' });
  await Comment.deleteMany({ taskId: task._id });
  res.json({ message: 'Deleted' });
});

// Comments
router.post('/tasks/:id/comments', auth, async (req, res) => {
  const task = await Task.findById(req.params.id);
  if (!task) return res.status(404).json({ message: 'Task not found' });

  const comment = await Comment.create({
    taskId: task._id,
    userId: req.user.id,
    text: req.body.text
  });

  const targetUser = req.user.role === 'manager' ? task.assignedTo : task.createdBy;
  await Notification.create({
    userId: targetUser,
    taskId: task._id,
    message: `New comment on: ${task.title}`,
    type: 'comment'
  });

  res.status(201).json(comment);
});

// Notifications
router.get('/notifications', auth, async (req, res) => {
  const items = await Notification.find({ userId: req.user.id }).sort({ createdAt: -1 });
  res.json(items);
});

router.patch('/notifications/:id/read', auth, async (req, res) => {
  const item = await Notification.findOneAndUpdate(
    { _id: req.params.id, userId: req.user.id },
    { isRead: true },
    { new: true }
  );
  res.json(item);
});

// Reports & Progress Summary (Manager)
router.get('/reports', auth, onlyManager, async (req, res) => {
  const tasks = await Task.find().populate('assignedTo', 'name email');
  const total = tasks.length;

  const byStatus = { Pending: 0, 'In Progress': 0, Completed: 0, Overdue: 0 };
  const byPriority = { Low: 0, Medium: 0, High: 0, Urgent: 0 };
  const performance = {};

  for (const t of tasks) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    byPriority[t.priority] = (byPriority[t.priority] || 0) + 1;

    const empId = String(t.assignedTo?._id || 'unknown');
    if (!performance[empId]) {
      performance[empId] = {
        employee: t.assignedTo?.name || 'Unknown',
        total: 0,
        completed: 0,
        overdue: 0
      };
    }
    performance[empId].total += 1;
    if (t.status === 'Completed') performance[empId].completed += 1;
    if (t.status === 'Overdue') performance[empId].overdue += 1;
  }

  const completionRate = total ? Math.round((byStatus.Completed / total) * 100) : 0;

  res.json({
    total,
    completionRate,
    byStatus,
    byPriority,
    employeePerformance: Object.values(performance)
  });
});

module.exports = router;
